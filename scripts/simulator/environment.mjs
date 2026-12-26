import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { clearTimeout } from 'node:timers';
import { URL } from 'node:url';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool, createPool } from '../../src/db/pool.js';

export function validateLocalTestDatabaseUrl(testDbUrl) {
  if (!testDbUrl) {
    throw new Error('TEST_DATABASE_URL must be explicitly set for simulator execution');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Simulator must never run with NODE_ENV=production');
  }
  const parsed = new URL(testDbUrl);
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported database protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`Refusing non-local database host: ${host}`);
  }
  if (host.includes('neon.tech')) {
    throw new Error('Refusing Neon remote database');
  }
  if (!parsed.pathname.toLowerCase().includes('test')) {
    throw new Error(`Refusing non-test database name: ${parsed.pathname}`);
  }
  return testDbUrl;
}

export async function startIsolatedSimulationEnvironment(testDbUrl) {
  validateLocalTestDatabaseUrl(testDbUrl);
  const jwtSecret = randomBytes(32).toString('hex');
  const webhookSecret = randomBytes(24).toString('hex');

  const env = parseEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: testDbUrl,
    TEST_DATABASE_URL: testDbUrl,
    JWT_SECRET: jwtSecret,
    PAYMENT_WEBHOOK_SECRET: webhookSecret,
    ENABLE_EVAL: 'true',
    AI_SUPPORT_ENABLED: 'false',
    LOG_LEVEL: 'silent',
    DISPATCH_POLL_INTERVAL_MS: '250',
    DISPATCH_BATCH_SIZE: '25',
  });

  const pool = createPool(env);
  await runMigrations(pool, 'up');

  const app = createApp(env, pool);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const workerProc = spawn('npx', ['tsx', 'src/workers/dispatchWorker.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDbUrl,
      JWT_SECRET: jwtSecret,
      PAYMENT_WEBHOOK_SECRET: webhookSecret,
      AI_SUPPORT_ENABLED: 'false',
      LOG_LEVEL: 'silent',
      DISPATCH_POLL_INTERVAL_MS: '250',
      DISPATCH_BATCH_SIZE: '25',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const workerErrors = [];
  workerProc.stderr?.on('data', (chunk) => {
    const line = chunk.toString('utf8').trim();
    if (line) workerErrors.push(line);
  });

  const health = await fetch(`${baseUrl}/readyz`, { signal: AbortSignal.timeout(5000) });
  if (!health.ok) {
    workerProc.kill('SIGTERM');
    server.close();
    await closePool();
    await pool.end();
    throw new Error(`Isolated API /readyz failed with ${health.status}`);
  }

  return {
    baseUrl,
    pool,
    webhookSecret,
    workerErrors,
    async stop() {
      workerProc.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          workerProc.kill('SIGKILL');
          resolve();
        }, 3000);
        workerProc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      await new Promise((resolve) => server.close(resolve));
      await closePool();
      await pool.end();
    },
  };
}
