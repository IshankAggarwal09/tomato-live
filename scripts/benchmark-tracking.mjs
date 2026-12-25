import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import { URL } from 'node:url';
import 'dotenv/config';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createPool } from '../src/db/pool.js';
import { processDueDispatchJobs } from '../src/modules/dispatch/dispatch.service.js';
import {
  buildExpectedDeliveries,
  createDeliveryTracker,
  percentile,
} from './benchmark-helpers.mjs';

async function mustOk(url, options, label) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`${label} failed with HTTP ${res.status}`);
  }
  return res.json();
}

async function main() {
  const totalStart = performance.now();
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (!testDbUrl) throw new Error('TEST_DATABASE_URL must be set');
  const parsed = new URL(testDbUrl);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    throw new Error(`Refusing to run benchmark against non-local host: ${parsed.hostname}`);
  }
  if (!parsed.pathname.includes('test')) {
    throw new Error(`Refusing to run benchmark against non-test database: ${parsed.pathname}`);
  }

  const pollIntervalMs = 2000;
  const pingIntervalMs = 5000;
  const movementRounds = 5;

  const env = parseEnv({
    ...process.env,
    DATABASE_URL: testDbUrl,
    ENABLE_EVAL: 'true',
    TRACKING_POLL_INTERVAL_MS: String(pollIntervalMs),
    LOG_LEVEL: 'silent',
  });
  const pool = createPool(env);
  const app = createApp(env, pool);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const memBeforeMb = Math.round(process.memoryUsage().rss / 1024 / 1024);

  let peakPoolTotal = 0;
  let peakPoolWaiting = 0;
  const poolSampler = setInterval(() => {
    peakPoolTotal = Math.max(peakPoolTotal, pool.totalCount);
    peakPoolWaiting = Math.max(peakPoolWaiting, pool.waitingCount);
  }, 100);

  const controllers = [];
  let subscribers = [];

  try {
    const { riders, restaurants, customers } = await mustOk(
      `${baseUrl}/api/eval/actors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: 10,
          restaurants: 1,
          customers: 10,
          near: { lat: 28.6139, lng: 77.209 },
          rider_capacity: 2,
        }),
      },
      'evalActors',
    );
    const restId = restaurants[0].id;
    const restToken = restaurants[0].token;

    for (let i = 0; i < riders.length; i++) {
      await mustOk(
        `${baseUrl}/api/riders/${riders[i].id}/location`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${riders[i].token}`,
          },
          body: JSON.stringify({ lat: 28.614 + i * 0.0001, lng: 77.21 + i * 0.0001 }),
        },
        `initialLocation(${i})`,
      );
    }

    const orders = [];
    for (let i = 0; i < 10; i++) {
      const custToken = customers[i].token;
      const order = await mustOk(
        `${baseUrl}/api/orders`,
        {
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
        },
        `createOrder(${i})`,
      );

      const ts = Math.floor(Date.now() / 1000);
      const rawWebhook = JSON.stringify({
        id: `evt_bench_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: order.total },
      });
      const v1 = createHmac('sha256', env.PAYMENT_WEBHOOK_SECRET)
        .update(`${ts}.${rawWebhook}`)
        .digest('hex');
      await mustOk(
        `${baseUrl}/api/payments/webhook`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
          body: rawWebhook,
        },
        `webhook(${i})`,
      );
      await mustOk(
        `${baseUrl}/api/orders/${order.id}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
          body: JSON.stringify({ status: 'ACCEPTED' }),
        },
        `accept(${i})`,
      );
      await mustOk(
        `${baseUrl}/api/orders/${order.id}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
          body: JSON.stringify({ status: 'READY' }),
        },
        `ready(${i})`,
      );
      orders.push({ id: order.id, custToken, rider: null });
    }

    await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 20 });

    for (const r of riders) {
      const offJson = await mustOk(
        `${baseUrl}/api/riders/${r.id}/offers`,
        { headers: { Authorization: `Bearer ${r.token}` } },
        'getOffers',
      );
      for (const off of offJson.offers ?? []) {
        await mustOk(
          `${baseUrl}/api/riders/${r.id}/offers/${off.offer_id}/accept`,
          { method: 'POST', headers: { Authorization: `Bearer ${r.token}` } },
          'acceptOffer',
        );
        await mustOk(
          `${baseUrl}/api/orders/${off.order_id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
            body: JSON.stringify({ status: 'PICKED_UP' }),
          },
          'pickupOrder',
        );
        const o = orders.find((x) => x.id === off.order_id);
        if (o) o.rider = r;
      }
    }

    const activeOrders = orders.filter((o) => o.rider !== null);
    const subAssignments = Array.from({ length: 100 }, (_, i) => {
      const order = activeOrders[i % activeOrders.length];
      return { subscriberId: i, orderId: order.id, riderId: order.rider.id, order };
    });

    const expectedDeliveries = buildExpectedDeliveries(subAssignments, movementRounds);
    const tracker = createDeliveryTracker(expectedDeliveries);
    const snapshotLatencies = [];
    const movementLatencies = [];
    const pingSentAt = new Map(); // `${orderId}:${lat.toFixed(5)}:${lng.toFixed(5)}` -> { round, sentAt }
    let established = 0;
    let validSnapshots = 0;
    let failedConnections = 0;

    subscribers = subAssignments.map((sub) => {
      const ac = new AbortController();
      controllers.push(ac);
      const start = performance.now();
      let gotSnapshot = false;

      return (async () => {
        try {
          const res = await fetch(`${baseUrl}/api/orders/${sub.orderId}/track`, {
            headers: { Authorization: `Bearer ${sub.order.custToken}` },
            signal: ac.signal,
          });
          if (res.status !== 200 || !res.body) {
            failedConnections++;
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
              let evName = '';
              let dataStr = '';
              for (const line of rawFrame.split('\n')) {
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
                const key = `${sub.orderId}:${data.location.lat.toFixed(5)}:${data.location.lng.toFixed(5)}`;
                const meta = pingSentAt.get(key);
                if (meta) {
                  const status = tracker.recordReceived(
                    sub.subscriberId,
                    sub.orderId,
                    data.rider_id ?? sub.riderId,
                    meta.round,
                    data.location.lat,
                    data.location.lng,
                  );
                  if (status === 'matched') {
                    movementLatencies.push(performance.now() - meta.sentAt);
                  }
                }
              }
            }
          }
        } catch (err) {
          if (!ac.signal.aborted) {
            failedConnections++;
            throw err;
          }
        }
      })();
    });

    const snapDeadline = performance.now() + 15000;
    while (validSnapshots < 100 && performance.now() < snapDeadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    const uniqueRiders = [...new Set(activeOrders.map((o) => o.rider))];
    let locationUpdatesSent = 0;
    for (let round = 1; round <= movementRounds; round++) {
      await Promise.all(
        uniqueRiders.map(async (r, idx) => {
          const lat = Number((28.615 + round * 0.002 + idx * 0.0001).toFixed(5));
          const lng = Number((77.211 + round * 0.002 + idx * 0.0001).toFixed(5));
          const sentAt = performance.now();
          for (const o of activeOrders.filter((x) => x.rider.id === r.id)) {
            pingSentAt.set(`${o.id}:${lat.toFixed(5)}:${lng.toFixed(5)}`, { round, sentAt });
            tracker.registerSentPing(o.id, r.id, round, lat, lng);
          }
          await mustOk(
            `${baseUrl}/api/riders/${r.id}/location`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
              body: JSON.stringify({ lat, lng }),
            },
            `ping(round=${round},rider=${idx})`,
          );
          locationUpdatesSent++;
        }),
      );
      if (round < movementRounds) {
        await new Promise((r) => setTimeout(r, pingIntervalMs));
      }
    }

    const deliveryDeadline = performance.now() + 10000;
    while (
      tracker.getSummary().matchedCount < expectedDeliveries.size &&
      performance.now() < deliveryDeadline
    ) {
      await new Promise((r) => setTimeout(r, 100));
    }

    for (const ac of controllers) ac.abort();
    await Promise.allSettled(subscribers);

    const summary = tracker.getSummary();
    const memAfterMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    snapshotLatencies.sort((a, b) => a - b);
    movementLatencies.sort((a, b) => a - b);

    const report = {
      connections_attempted: 100,
      connections_established: established,
      valid_snapshots: validSnapshots,
      failed_connections: failedConnections,
      active_orders: activeOrders.length,
      unique_assigned_riders: uniqueRiders.length,
      subscribers_per_order: Math.round(100 / activeOrders.length),
      movement_rounds: movementRounds,
      tracking_poll_interval_ms: pollIntervalMs,
      location_ping_interval_ms: pingIntervalMs,
      location_updates_sent: locationUpdatesSent,
      expected_client_deliveries: summary.expectedCount,
      matched_client_deliveries: summary.matchedCount,
      missing_updates: summary.missingCount,
      duplicate_updates: summary.duplicateCount,
      unexpected_updates: summary.unexpectedCount,
      incorrect_coordinates: summary.incorrectCoordinatesCount,
      p50_snapshot_latency_ms: percentile(snapshotLatencies, 50),
      p95_snapshot_latency_ms: percentile(snapshotLatencies, 95),
      p99_snapshot_latency_ms: percentile(snapshotLatencies, 99),
      p50_movement_latency_ms: percentile(movementLatencies, 50),
      p95_movement_latency_ms: percentile(movementLatencies, 95),
      p99_movement_latency_ms: percentile(movementLatencies, 99),
      peak_pool_total: peakPoolTotal,
      peak_pool_waiting: peakPoolWaiting,
      pool_idle_after_cleanup: pool.idleCount,
      memory_before_mb: memBeforeMb,
      memory_after_mb: memAfterMb,
      total_duration_ms: Math.round(performance.now() - totalStart),
    };

    console.log(JSON.stringify(report, null, 2));

    if (
      failedConnections > 0 ||
      validSnapshots !== 100 ||
      summary.missingCount > 0 ||
      summary.duplicateCount > 0 ||
      summary.unexpectedCount > 0 ||
      summary.incorrectCoordinatesCount > 0
    ) {
      throw new Error('Benchmark correctness assertions failed');
    }
  } finally {
    clearInterval(poolSampler);
    for (const ac of controllers) ac.abort();
    await Promise.allSettled(subscribers);
    await pool.end();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
