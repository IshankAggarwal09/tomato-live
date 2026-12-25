import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';
import 'dotenv/config';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createPool } from '../src/db/pool.js';
import { processDueDispatchJobs } from '../src/modules/dispatch/dispatch.service.js';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

async function main() {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (!testDbUrl) throw new Error('TEST_DATABASE_URL must be set');
  const parsed = new URL(testDbUrl);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    throw new Error(`Refusing to run benchmark against non-local host: ${parsed.hostname}`);
  }
  if (!parsed.pathname.includes('test')) {
    throw new Error(`Refusing to run benchmark against non-test database: ${parsed.pathname}`);
  }

  const env = parseEnv({
    ...process.env,
    DATABASE_URL: testDbUrl,
    ENABLE_EVAL: 'true',
    TRACKING_POLL_INTERVAL_MS: '200',
  });
  const pool = createPool(env);
  const app = createApp(env, pool);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const memBeforeMb = Math.round(process.memoryUsage().rss / 1024 / 1024);

  const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders: 10,
      restaurants: 1,
      customers: 10,
      near: { lat: 28.6139, lng: 77.209 },
      rider_capacity: 2,
    }),
  });
  const { riders, restaurants, customers } = await evalRes.json();
  const restId = restaurants[0].id;
  const restToken = restaurants[0].token;

  for (let i = 0; i < riders.length; i++) {
    await fetch(`${baseUrl}/api/riders/${riders[i].id}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riders[i].token}` },
      body: JSON.stringify({ lat: 28.614 + i * 0.0001, lng: 77.21 + i * 0.0001 }),
    });
  }

  const orders = [];
  for (let i = 0; i < 10; i++) {
    const custToken = customers[i].token;
    const oRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${custToken}`,
        'Idempotency-Key': `bench-${randomUUID()}`,
      },
      body: JSON.stringify({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.63, lng: 77.22 },
      }),
    });
    const order = await oRes.json();

    const ts = Math.floor(Date.now() / 1000);
    const rawWebhook = JSON.stringify({
      id: `evt_bench_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const v1 = createHmac('sha256', env.PAYMENT_WEBHOOK_SECRET)
      .update(`${ts}.${rawWebhook}`)
      .digest('hex');
    await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
      body: rawWebhook,
    });
    await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
      body: JSON.stringify({ status: 'ACCEPTED' }),
    });
    await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
      body: JSON.stringify({ status: 'READY' }),
    });
    orders.push({ id: order.id, custToken, rider: null });
  }

  await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 20 });

  for (const r of riders) {
    const offRes = await fetch(`${baseUrl}/api/riders/${r.id}/offers`, {
      headers: { Authorization: `Bearer ${r.token}` },
    });
    const offJson = await offRes.json();
    for (const off of offJson.offers ?? []) {
      await fetch(`${baseUrl}/api/riders/${r.id}/offers/${off.offer_id}/accept`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${r.token}` },
      });
      await fetch(`${baseUrl}/api/orders/${off.order_id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
        body: JSON.stringify({ status: 'PICKED_UP' }),
      });
      const o = orders.find((x) => x.id === off.order_id);
      if (o) o.rider = r;
    }
  }

  const activeOrders = orders.filter((o) => o.rider !== null);
  const snapshotLatencies = [];
  const movementLatencies = [];
  const pingSentAt = new Map();
  const seenDeliveries = new Set();
  let duplicateUpdates = 0;
  let established = 0;
  let validSnapshots = 0;
  let failed = 0;

  const controllers = [];
  const subscribers = Array.from({ length: 100 }, (_, i) => {
    const order = activeOrders[i % activeOrders.length];
    const ac = new AbortController();
    controllers.push(ac);
    const start = performance.now();
    let gotSnapshot = false;

    return (async () => {
      try {
        const res = await fetch(`${baseUrl}/api/orders/${order.id}/track`, {
          headers: { Authorization: `Bearer ${order.custToken}` },
          signal: ac.signal,
        });
        if (res.status !== 200 || !res.body) {
          failed++;
          return;
        }
        established++;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sep;
          while ((sep = buffer.indexOf('\n\n')) !== -1) {
            const rawFrame = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            const lines = rawFrame.split('\n');
            let evName = '';
            let dataStr = '';
            for (const line of lines) {
              if (line.startsWith('event: ')) evName = line.slice(7).trim();
              else if (line.startsWith('data: ')) dataStr = line.slice(6).trim();
            }
            if (!evName || !dataStr) continue;
            const data = JSON.parse(dataStr);
            if (evName === 'snapshot' && !gotSnapshot) {
              gotSnapshot = true;
              validSnapshots++;
              snapshotLatencies.push(performance.now() - start);
            } else if (evName === 'rider_location' && data.location) {
              const key = `${order.id}:${data.location.lat.toFixed(5)}:${data.location.lng.toFixed(5)}`;
              const sentAt = pingSentAt.get(key);
              if (sentAt !== undefined) {
                const subKey = `${i}:${key}`;
                if (seenDeliveries.has(subKey)) {
                  duplicateUpdates++;
                } else {
                  seenDeliveries.add(subKey);
                  movementLatencies.push(performance.now() - sentAt);
                }
              }
            }
          }
        }
      } catch {
        // aborted at end
      }
    })();
  });

  // Wait for all 100 snapshots
  const snapDeadline = performance.now() + 10000;
  while (validSnapshots < 100 && performance.now() < snapDeadline) {
    await new Promise((r) => setTimeout(r, 100));
  }

  // Send 5 distinct location updates per active rider
  const uniqueRiders = [...new Set(activeOrders.map((o) => o.rider))];
  let locationUpdatesSent = 0;
  for (let round = 1; round <= 5; round++) {
    await Promise.all(
      uniqueRiders.map(async (r, idx) => {
        const lat = Number((28.615 + round * 0.002 + idx * 0.0001).toFixed(5));
        const lng = Number((77.211 + round * 0.002 + idx * 0.0001).toFixed(5));
        const sentAt = performance.now();
        for (const o of activeOrders.filter((x) => x.rider.id === r.id)) {
          pingSentAt.set(`${o.id}:${lat.toFixed(5)}:${lng.toFixed(5)}`, sentAt);
        }
        await fetch(`${baseUrl}/api/riders/${r.id}/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
          body: JSON.stringify({ lat, lng }),
        });
        locationUpdatesSent++;
      }),
    );
    await new Promise((r) => setTimeout(r, 400));
  }

  // Allow final SSE delivery
  await new Promise((r) => setTimeout(r, 800));
  for (const ac of controllers) ac.abort();
  await Promise.allSettled(subscribers);

  const memAfterMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  snapshotLatencies.sort((a, b) => a - b);
  movementLatencies.sort((a, b) => a - b);

  const expectedClientDeliveries = locationUpdatesSent * 10; // 10 subscribers per order
  const matchedClientDeliveries = seenDeliveries.size;

  console.log(
    JSON.stringify(
      {
        connections_attempted: 100,
        connections_established: established,
        valid_snapshots: validSnapshots,
        failed_connections: failed,
        location_updates_sent: locationUpdatesSent,
        expected_client_deliveries: expectedClientDeliveries,
        matched_client_deliveries: matchedClientDeliveries,
        missing_updates: Math.max(0, expectedClientDeliveries - matchedClientDeliveries),
        duplicate_updates: duplicateUpdates,
        p50_snapshot_latency_ms: percentile(snapshotLatencies, 50),
        p95_snapshot_latency_ms: percentile(snapshotLatencies, 95),
        p99_snapshot_latency_ms: percentile(snapshotLatencies, 99),
        p50_movement_latency_ms: percentile(movementLatencies, 50),
        p95_movement_latency_ms: percentile(movementLatencies, 95),
        p99_movement_latency_ms: percentile(movementLatencies, 99),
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

  await pool.end();
  server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
