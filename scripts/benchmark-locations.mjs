import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';

const testDbUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://tomato_test:tomato_test_pass@127.0.0.1:5435/tomato_live_test';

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
  const { riders } = await evalRes.json();

  const latencies = [];
  let ok = 0;
  let failed = 0;
  const totalRequests = 1000;
  const concurrency = 25;
  const startAll = performance.now();

  for (let i = 0; i < totalRequests; i += concurrency) {
    const batch = Array.from({ length: concurrency }, (_, j) => {
      const r = riders[(i + j) % riders.length];
      const t0 = performance.now();
      return fetch(`${baseUrl}/api/riders/${r.id}/location`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${r.token}`,
        },
        body: JSON.stringify({ lat: 28.6139, lng: 77.209 }),
      }).then((res) => {
        latencies.push(performance.now() - t0);
        if (res.status === 200) ok++;
        else failed++;
      });
    });
    await Promise.all(batch);
  }

  const totalMs = performance.now() - startAll;
  latencies.sort((a, b) => a - b);
  const p = (pct) => Math.round(latencies[Math.floor((latencies.length - 1) * pct)] ?? 0);

  const pool = getPool(env);
  const { rows } = await pool.query('SELECT count(*)::int AS c FROM rider_locations');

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
        rider_locations_rows: rows[0].c,
      },
      null,
      2,
    ),
  );
} finally {
  server.close();
  await closePool();
}
