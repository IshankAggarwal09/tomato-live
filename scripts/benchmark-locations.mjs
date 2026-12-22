import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';

const testDbUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://tomato_test:tomato_test_pass@127.0.0.1:5435/tomato_live_test';

if (!testDbUrl.includes('127.0.0.1') && !testDbUrl.includes('localhost')) {
  throw new Error('Benchmark must only run against local test database');
}

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: 'benchmark-jwt-secret-at-least-32-characters',
  ENABLE_EVAL: 'true',
});

const app = createApp(env);
const server = app.listen(0, '127.0.0.1');

await new Promise((resolve) => server.once('listening', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders: 100,
      restaurants: 0,
      customers: 0,
      near: { lat: 28.6139, lng: 77.209 },
      rider_capacity: 2,
    }),
  });
  assert.equal(evalRes.status, 200);
  const { riders } = await evalRes.json();
  assert.equal(riders.length, 100);
  const riderIds = riders.map((r) => r.id);

  const latencies = [];
  let ok = 0;
  let failed = 0;
  const totalRequests = 1000;
  const concurrency = 25;
  const startAll = performance.now();

  for (let i = 0; i < totalRequests; i += concurrency) {
    const batch = Array.from({ length: concurrency }, async (_, j) => {
      const reqIndex = i + j;
      const r = riders[reqIndex % riders.length];
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/riders/${r.id}/location`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${r.token}`,
        },
        body: JSON.stringify({
          lat: 28.6139 + (reqIndex % 10) * 0.0001,
          lng: 77.209 + (reqIndex % 10) * 0.0001,
        }),
      });
      latencies.push(performance.now() - t0);
      if (res.status === 200) {
        const body = await res.json();
        assert.equal(body.rider_id, r.id);
        assert.equal(body.online, true);
        ok++;
      } else {
        failed++;
      }
    });
    await Promise.all(batch);
  }

  const totalMs = performance.now() - startAll;
  latencies.sort((a, b) => a - b);
  const p = (pct) => Math.round(latencies[Math.floor((latencies.length - 1) * pct)] ?? 0);

  const pool = getPool(env);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS row_count, min(revision)::int AS min_rev
     FROM rider_locations
     WHERE rider_id = ANY($1::uuid[])`,
    [riderIds],
  );

  assert.equal(rows[0]?.row_count, 100);
  assert.ok((rows[0]?.min_rev ?? 0) >= 11);
  assert.equal(failed, 0);

  console.log(
    JSON.stringify(
      {
        requests_attempted: totalRequests,
        successful_requests: ok,
        failed_requests: failed,
        total_duration_ms: Math.round(totalMs),
        requests_per_sec: Math.round((totalRequests / totalMs) * 1000),
        p50_ms: p(0.5),
        p95_ms: p(0.95),
        p99_ms: p(0.99),
        benchmark_rider_locations_rows: rows[0]?.row_count,
        min_revision: rows[0]?.min_rev,
      },
      null,
      2,
    ),
  );
} finally {
  server.close();
  await closePool();
}
