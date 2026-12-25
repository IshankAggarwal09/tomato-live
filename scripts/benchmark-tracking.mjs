import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';

const testDbUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://tomato_test:tomato_test_pass@127.0.0.1:5435/tomato_live_test';

if (!testDbUrl.includes('127.0.0.1') && !testDbUrl.includes('localhost')) {
  throw new Error('Tracking benchmark must only run against local test database');
}

const env = parseEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: 'benchmark-tracking-jwt-secret-at-least-32-chars',
  ENABLE_EVAL: 'true',
  TRACKING_POLL_INTERVAL_MS: '200',
  TRACKING_MAX_STREAM_MS: '10000',
});

const app = createApp(env);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  const memBeforeMb = Math.round(process.memoryUsage().rss / 1024 / 1024);

  const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders: 5,
      restaurants: 1,
      customers: 10,
      near: { lat: 28.6139, lng: 77.209 },
      rider_capacity: 2,
    }),
  });
  assert.equal(evalRes.status, 200);
  const { restaurants, customers } = await evalRes.json();
  const restId = restaurants[0].id;

  const orders = [];
  for (let i = 0; i < 10; i++) {
    const cust = customers[i];
    const res = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cust.token}`,
        'Idempotency-Key': `bench-trk-${i}-${Date.now()}`,
      },
      body: JSON.stringify({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.62, lng: 77.215 },
      }),
    });
    assert.equal(res.status, 201);
    const o = await res.json();
    orders.push({ id: o.id, token: cust.token });
  }

  const totalConnections = 100;
  const controllers = [];
  const snapshotLatencies = [];
  let established = 0;
  let failed = 0;

  await Promise.all(
    Array.from({ length: totalConnections }, async (_, i) => {
      const target = orders[i % orders.length];
      const ac = new AbortController();
      controllers.push(ac);
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}/api/orders/${target.id}/track`, {
          headers: { Authorization: `Bearer ${target.token}` },
          signal: ac.signal,
        });
        if (res.status !== 200) {
          failed++;
          return;
        }
        established++;
        const reader = res.body.getReader();
        const { value } = await reader.read();
        if (value) {
          snapshotLatencies.push(performance.now() - t0);
        }
      } catch {
        failed++;
      }
    }),
  );

  snapshotLatencies.sort((a, b) => a - b);
  const p = (pct) =>
    Math.round(snapshotLatencies[Math.floor((snapshotLatencies.length - 1) * pct)] ?? 0);

  for (const ac of controllers) ac.abort();
  await new Promise((r) => setTimeout(r, 100));

  const pool = getPool(env);
  const memAfterMb = Math.round(process.memoryUsage().rss / 1024 / 1024);

  console.log(
    JSON.stringify(
      {
        connections_attempted: totalConnections,
        connections_established: established,
        failed_connections: failed,
        p50_first_snapshot_ms: p(0.5),
        p95_first_snapshot_ms: p(0.95),
        p99_first_snapshot_ms: p(0.99),
        pool_total: pool.totalCount,
        pool_idle: pool.idleCount,
        pool_waiting: pool.waitingCount,
        memory_before_mb: memBeforeMb,
        memory_after_mb: memAfterMb,
      },
      null,
      2,
    ),
  );
} finally {
  server.close();
  await closePool();
}
