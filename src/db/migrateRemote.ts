import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv, type Env } from '../config/env.js';
import { runMigrations } from './migrate.js';
import { createPool } from './pool.js';

const INSECURE_SSL_MODES = new Set(['disable', 'allow', 'prefer', 'no-verify']);
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export function validateRemoteDatabaseUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('DIRECT_DATABASE_URL is not a valid URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DIRECT_DATABASE_URL must use postgres:// or postgresql:// scheme');
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || LOCAL_HOSTNAMES.has(host) || host.endsWith('.local')) {
    throw new Error('DIRECT_DATABASE_URL cannot target localhost or loopback addresses');
  }

  if (host.includes('-pooler')) {
    throw new Error('DIRECT_DATABASE_URL must use a direct Neon host, not a -pooler host');
  }
  if (!host.endsWith('.neon.tech')) {
    throw new Error('DIRECT_DATABASE_URL must target a Neon (*.neon.tech) host');
  }
  if (parsed.searchParams.has('host') || parsed.searchParams.has('hostaddr')) {
    throw new Error('DIRECT_DATABASE_URL cannot contain conflicting host/hostaddr parameters');
  }

  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (!dbName) {
    throw new Error('DIRECT_DATABASE_URL must specify a database name');
  }
  if (dbName === 'tomato_live_test') {
    throw new Error('DIRECT_DATABASE_URL cannot target the test database');
  }

  const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
  if (sslMode && INSECURE_SSL_MODES.has(sslMode)) {
    throw new Error('DIRECT_DATABASE_URL cannot use an insecure sslmode');
  }

  return parsed;
}

export function loadAndValidateRemoteConfig(envFilePath = '.env.neon.local'): {
  directUrl: string;
  config: Env;
} {
  if (!existsSync(envFilePath)) {
    throw new Error(`Remote environment file not found: ${envFilePath}`);
  }

  const parsedEnv = dotenv.parse(readFileSync(envFilePath, 'utf8'));
  const directUrl = parsedEnv.DIRECT_DATABASE_URL?.trim();
  if (!directUrl) {
    throw new Error('DIRECT_DATABASE_URL must be set in .env.neon.local');
  }

  validateRemoteDatabaseUrl(directUrl);

  const dbSsl = parsedEnv.DB_SSL?.trim() || 'true';
  if (dbSsl === 'false') {
    throw new Error('DB_SSL cannot be false for remote migrations');
  }

  const config = parseEnv({
    NODE_ENV: 'production',
    DATABASE_URL: directUrl,
    JWT_SECRET: 'remote-migration-cli-does-not-issue-jwts',
    DB_SSL: dbSsl,
  });

  return { directUrl, config };
}

async function main(): Promise<void> {
  const command = process.argv[2] as 'up' | 'status' | undefined;
  if (!command || !['up', 'status'].includes(command)) {
    console.error('Usage: tsx src/db/migrateRemote.ts <up|status>');
    process.exit(1);
  }

  const { directUrl, config } = loadAndValidateRemoteConfig('.env.neon.local');
  const pool = createPool(config, directUrl);
  try {
    const result = await runMigrations(pool, command);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : 'Remote migration failed');
    process.exit(1);
  });
}
