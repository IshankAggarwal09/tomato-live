import { execSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import 'dotenv/config';
import { generateIsolatedTestArea } from '../smoke-helpers.mjs';
import { createSeededRng, parseSimulatorArgs } from './config.mjs';
import { startIsolatedSimulationEnvironment } from './environment.mjs';
import { runDatabaseIntegrityAudit } from './integrity.mjs';
import { createMetricsCollector, writeSanitizedReport } from './metrics.mjs';

async function httpJson(url, options, metrics, timeoutMs = 10000) {
  const start = performance.now();
  try {
    const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    const elapsed = performance.now() - start;
    metrics.recordHttp(res.status, elapsed);
    const text = await res.text();
    const body = text ? JSON.parse(text) : null;
    return { status: res.status, ok: res.ok, body, elapsedMs: elapsed };
  } catch (err) {
    const elapsed = performance.now() - start;
    metrics.recordHttp('network_error', elapsed);
    throw err;
  }
}

async function main() {
  const config = parseSimulatorArgs();
  const runId = randomUUID().slice(0, 8);
  const rng = createSeededRng(config.seed);
  const metrics = createMetricsCollector();
  const testDbUrl = process.env.TEST_DATABASE_URL;
  const env = await startIsolatedSimulationEnvironment(testDbUrl);

  const simStart = performance.now();
  const center = generateIsolatedTestArea(5);
  const orderIds = new Set();
  const orderState = new Map(); // orderId -> { deliveryLoc, readyAt, assignedAt }
  const lifecycle = {
    ordersAttempted: 0,
    ordersCreated: 0,
    ordersPaid: 0,
    ordersAccepted: 0,
    ordersReady: 0,
    ordersAssigned: 0,
    ordersPickedUp: 0,
    ordersDelivered: 0,
    locationPingsAttempted: 0,
    locationPingsSucceeded: 0,
    unexpectedErrors: 0,
  };

  let stopping = false;
  const handleSignal = async () => {
    stopping = true;
    await env.stop();
    process.exit(1);
  };
  process.once('SIGINT', () => void handleSignal());
  process.once('SIGTERM', () => void handleSignal());

  try {
    const evalRes = await httpJson(
      `${env.baseUrl}/api/eval/actors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: config.riders,
          restaurants: config.restaurants,
          customers: config.customers,
          near: center,
          rider_capacity: config.riderCapacity,
        }),
      },
      metrics,
      20000,
    );
    if (!evalRes.ok) throw new Error(`evalActors failed: ${evalRes.status}`);
    const { riders, restaurants, customers } = evalRes.body;

    // Cache restaurant menus
    const menus = new Map();
    for (const rest of restaurants) {
      const mRes = await httpJson(
        `${env.baseUrl}/api/restaurants/${rest.id}/menu`,
        { headers: { Authorization: `Bearer ${customers[0].token}` } },
        metrics,
      );
      menus.set(rest.id, mRes.body?.items ?? [{ sku: 'ITEM-1' }]);
    }

    // Initialize rider positions and start rider loops
    const riderStates = riders.map((r, idx) => ({
      ...r,
      lat: Number((center.lat + (rng() - 0.5) * 0.02).toFixed(6)),
      lng: Number((center.lng + (rng() - 0.5) * 0.02).toFixed(6)),
      activeOrders: [], // { orderId, status: 'ASSIGNED' | 'PICKED_UP', deliveryLoc, stepsRemaining }
      pingsSent: 0,
      completedCount: 0,
      staggerMs: (idx * 50) % config.locationIntervalMs,
    }));

    const pingRider = async (r) => {
      lifecycle.locationPingsAttempted++;
      const res = await httpJson(
        `${env.baseUrl}/api/riders/${r.id}/location`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${r.token}` },
          body: JSON.stringify({ lat: r.lat, lng: r.lng }),
        },
        metrics,
      );
      if (res.ok) {
        lifecycle.locationPingsSucceeded++;
        r.pingsSent++;
        metrics.recordLatency('riderLocation', res.elapsedMs);
      }
    };

    await Promise.all(riderStates.map((r) => pingRider(r)));

    const offerPollIntervals = [];
    const locationIntervals = [];
    let totalOfferPollRequests = 0;
    let skippedFullCapacityPolls = 0;

    const riderLoops = riderStates.map(async (r) => {
      await new Promise((res) => setTimeout(res, r.staggerMs));
      let lastLocAt = performance.now();
      let lastOfferAt = performance.now();
      const acceptingOffers = new Set();

      const locationLoop = (async () => {
        while (!stopping && lifecycle.ordersDelivered < config.orders) {
          try {
            const now = performance.now();
            locationIntervals.push(now - lastLocAt);
            lastLocAt = now;

            if (r.activeOrders.length > 0) {
              const routeRes = await httpJson(
                `${env.baseUrl}/api/riders/${r.id}/route`,
                { headers: { Authorization: `Bearer ${r.token}` } },
                metrics,
              );
              const stops = routeRes.ok && routeRes.body?.stops ? routeRes.body.stops : [];
              const nextStop = stops[0];

              if (nextStop?.location) {
                r.lat = Number((r.lat + (nextStop.location.lat - r.lat) * 0.6).toFixed(6));
                r.lng = Number((r.lng + (nextStop.location.lng - r.lng) * 0.6).toFixed(6));
                await pingRider(r);

                const distApproxDeg = Math.hypot(
                  nextStop.location.lat - r.lat,
                  nextStop.location.lng - r.lng,
                );
                if (distApproxDeg <= 0.003) {
                  const targetStatus = nextStop.type === 'PICKUP' ? 'PICKED_UP' : 'DELIVERED';
                  const stRes = await httpJson(
                    `${env.baseUrl}/api/orders/${nextStop.order_id}/status`,
                    {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${r.token}`,
                      },
                      body: JSON.stringify({ status: targetStatus }),
                    },
                    metrics,
                  );
                  if (stRes.ok) {
                    if (targetStatus === 'PICKED_UP') {
                      lifecycle.ordersPickedUp++;
                      const ao = r.activeOrders.find((o) => o.orderId === nextStop.order_id);
                      if (ao) ao.status = 'PICKED_UP';
                    } else {
                      lifecycle.ordersDelivered++;
                      r.completedCount++;
                      const meta = orderState.get(nextStop.order_id);
                      if (meta?.createdAt) {
                        meta.deliveredAt = performance.now();
                        metrics.recordLatency('orderCompletion', meta.deliveredAt - meta.createdAt);
                      }
                      const idx = r.activeOrders.findIndex((o) => o.orderId === nextStop.order_id);
                      if (idx !== -1) r.activeOrders.splice(idx, 1);
                    }
                  }
                }
              } else {
                await pingRider(r);
              }
            } else {
              r.lat = Number((r.lat + (rng() - 0.5) * 0.0005).toFixed(6));
              r.lng = Number((r.lng + (rng() - 0.5) * 0.0005).toFixed(6));
              await pingRider(r);
            }
          } catch {
            lifecycle.unexpectedErrors++;
          }
          await new Promise((res) => setTimeout(res, config.locationIntervalMs));
        }
      })();

      const offerLoop = (async () => {
        while (!stopping && lifecycle.ordersDelivered < config.orders) {
          try {
            const now = performance.now();
            offerPollIntervals.push(now - lastOfferAt);
            lastOfferAt = now;

            if (r.activeOrders.length < config.riderCapacity) {
              totalOfferPollRequests++;
              const offRes = await httpJson(
                `${env.baseUrl}/api/riders/${r.id}/offers`,
                { headers: { Authorization: `Bearer ${r.token}` } },
                metrics,
              );
              metrics.recordLatency('offerDiscovery', offRes.elapsedMs);
              const offers = offRes.body?.offers ?? [];
              for (const off of offers) {
                if (!orderIds.has(off.order_id)) continue;
                if (r.activeOrders.length >= config.riderCapacity) break;
                if (acceptingOffers.has(off.offer_id)) continue;
                acceptingOffers.add(off.offer_id);
                const accRes = await httpJson(
                  `${env.baseUrl}/api/riders/${r.id}/offers/${off.offer_id}/accept`,
                  { method: 'POST', headers: { Authorization: `Bearer ${r.token}` } },
                  metrics,
                );
                if (accRes.ok) {
                  metrics.recordLatency('offerAccept', accRes.elapsedMs);
                  lifecycle.ordersAssigned++;
                  const meta = orderState.get(off.order_id);
                  if (meta) {
                    meta.assignedAt = performance.now();
                    if (meta.readyAt) {
                      metrics.recordLatency('readyToAssign', meta.assignedAt - meta.readyAt);
                    }
                  }
                  r.activeOrders.push({
                    orderId: off.order_id,
                    status: 'ASSIGNED',
                    deliveryLoc: meta?.deliveryLoc ?? center,
                    stepsRemaining: 1,
                  });
                }
              }
            } else {
              skippedFullCapacityPolls++;
            }
          } catch {
            lifecycle.unexpectedErrors++;
          }
          await new Promise((res) => setTimeout(res, config.offerPollIntervalMs));
        }
      })();

      await Promise.all([locationLoop, offerLoop]);
    });

    // Progress printer
    const progressTimer = setInterval(() => {
      const elapsedSec = Math.round((performance.now() - simStart) / 1000);
      console.log(
        `[SIM ${elapsedSec}s] created=${lifecycle.ordersCreated}/${config.orders} paid=${lifecycle.ordersPaid} ready=${lifecycle.ordersReady} assigned=${lifecycle.ordersAssigned} delivered=${lifecycle.ordersDelivered} pings=${lifecycle.locationPingsSucceeded}`,
      );
    }, 5000);

    // Schedule order arrivals across orderArrivalWindowSeconds
    const windowMs = config.orderArrivalWindowSeconds * 1000;
    const orderPromises = Array.from({ length: config.orders }, (_, i) => {
      const delayMs = Math.floor((i / config.orders) * windowMs);
      return (async () => {
        await new Promise((res) => setTimeout(res, delayMs));
        if (stopping) return;
        lifecycle.ordersAttempted++;
        const cust = customers[i % customers.length];
        const rest = restaurants[i % restaurants.length];
        const menuItems = menus.get(rest.id) ?? [{ sku: 'ITEM-1' }];
        const sku = menuItems[0]?.sku ?? 'ITEM-1';
        const deliveryLoc = {
          lat: Number((center.lat + (rng() - 0.5) * 0.03).toFixed(6)),
          lng: Number((center.lng + (rng() - 0.5) * 0.03).toFixed(6)),
        };

        const createRes = await httpJson(
          `${env.baseUrl}/api/orders`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cust.token}`,
              'Idempotency-Key': `sim-${runId}-${i}`,
            },
            body: JSON.stringify({
              restaurant_id: rest.id,
              items: [{ sku, quantity: 1 }],
              delivery_location: deliveryLoc,
            }),
          },
          metrics,
        );
        if (createRes.status !== 201) {
          lifecycle.unexpectedErrors++;
          return;
        }
        const order = createRes.body;
        orderIds.add(order.id);
        orderState.set(order.id, { deliveryLoc, createdAt: performance.now() });
        lifecycle.ordersCreated++;
        metrics.recordLatency('orderCreate', createRes.elapsedMs);

        // Signed payment webhook
        const ts = Math.floor(Date.now() / 1000);
        const rawWebhook = JSON.stringify({
          id: `evt_sim_${runId}_${i}`,
          type: 'payment.succeeded',
          data: { order_id: order.id, amount: order.total },
        });
        const v1 = createHmac('sha256', env.webhookSecret)
          .update(`${ts}.${rawWebhook}`)
          .digest('hex');
        const payRes = await httpJson(
          `${env.baseUrl}/api/payments/webhook`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
            body: rawWebhook,
          },
          metrics,
        );
        if (!payRes.ok) {
          lifecycle.unexpectedErrors++;
          return;
        }
        lifecycle.ordersPaid++;
        metrics.recordLatency('payment', payRes.elapsedMs);

        // Restaurant ACCEPTED -> READY
        const accRes = await httpJson(
          `${env.baseUrl}/api/orders/${order.id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rest.token}` },
            body: JSON.stringify({ status: 'ACCEPTED' }),
          },
          metrics,
        );
        if (!accRes.ok) {
          lifecycle.unexpectedErrors++;
          return;
        }
        lifecycle.ordersAccepted++;
        metrics.recordLatency('restaurantTransition', accRes.elapsedMs);

        await new Promise((res) => setTimeout(res, 100 + Math.floor(rng() * 200)));
        const readyRes = await httpJson(
          `${env.baseUrl}/api/orders/${order.id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rest.token}` },
            body: JSON.stringify({ status: 'READY' }),
          },
          metrics,
        );
        if (!readyRes.ok) {
          lifecycle.unexpectedErrors++;
          return;
        }
        lifecycle.ordersReady++;
        orderState.get(order.id).readyAt = performance.now();
        metrics.recordLatency('restaurantTransition', readyRes.elapsedMs);
      })();
    });

    await Promise.all(orderPromises);
    const drainStart = performance.now();
    const drainDeadline = drainStart + config.maximumDrainSeconds * 1000;
    while (lifecycle.ordersDelivered < config.orders && performance.now() < drainDeadline) {
      await new Promise((res) => setTimeout(res, 500));
    }
    stopping = true;
    clearInterval(progressTimer);
    await Promise.allSettled(riderLoops);

    const totalDurationMs = Math.round(performance.now() - simStart);
    const drainDurationMs = Math.round(performance.now() - drainStart);

    const integrity = await runDatabaseIntegrityAudit(
      env.pool,
      [...orderIds],
      riderStates.map((r) => r.id),
      config.riderCapacity,
    );
    for (const ms of integrity.readyToFirstOfferMs ?? []) {
      metrics.recordLatency('readyToFirstOffer', ms);
    }
    delete integrity.readyToFirstOfferMs;

    const metricSummary = metrics.summarize();
    const uniqueMovingRiders = riderStates.filter((r) => r.pingsSent > 0).length;

    const passed =
      integrity.totalOrders === config.orders &&
      integrity.deliveredOrders === config.orders &&
      integrity.deliveredUnpaid === 0 &&
      integrity.duplicatePayments === 0 &&
      integrity.doubleAssignments === 0 &&
      integrity.capacityViolations === 0 &&
      integrity.overlappingSlotReservations === 0 &&
      integrity.lateAcceptances === 0 &&
      integrity.leakedOffersOnDelivered === 0 &&
      integrity.activeJobsOnDelivered === 0 &&
      uniqueMovingRiders === config.riders &&
      lifecycle.unexpectedErrors === 0;

    let gitSha = 'unknown';
    try {
      gitSha = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
    } catch {
      // ignore
    }

    const { computePercentiles } = await import('./metrics.mjs');
    const cutoffAt = simStart + config.orderArrivalWindowSeconds * 1000;
    const states = [...orderState.values()];
    const arrivalWindowSnapshot = {
      windowSeconds: config.orderArrivalWindowSeconds,
      ordersCreatedWithinWindow: states.filter((s) => s.createdAt && s.createdAt <= cutoffAt)
        .length,
      ordersReadyWithinWindow: states.filter((s) => s.readyAt && s.readyAt <= cutoffAt).length,
      ordersAssignedWithinWindow: states.filter((s) => s.assignedAt && s.assignedAt <= cutoffAt)
        .length,
      ordersDeliveredWithinWindow: states.filter((s) => s.deliveredAt && s.deliveredAt <= cutoffAt)
        .length,
      ordersDeliveredDuringDrain: states.filter((s) => s.deliveredAt && s.deliveredAt > cutoffAt)
        .length,
    };

    const report = {
      runId,
      gitSha,
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      config,
      lifecycle,
      uniqueMovingRiders,
      totalDurationMs,
      drainDurationMs,
      polling: {
        configuredOfferPollIntervalMs: config.offerPollIntervalMs,
        configuredLocationIntervalMs: config.locationIntervalMs,
        totalOfferPollRequests,
        skippedFullCapacityPolls,
        observedOfferPollInterval: computePercentiles(offerPollIntervals),
        observedLocationInterval: computePercentiles(locationIntervals),
      },
      arrivalWindowSnapshot,
      metrics: metricSummary,
      integrity,
      workerErrorsCount: env.workerErrors.length,
      verdict: passed ? 'PASS' : 'FAIL',
    };

    const reportPath = await writeSanitizedReport(runId, report);
    console.log(JSON.stringify({ ...report, reportPath }, null, 2));

    if (!passed) {
      throw new Error('Simulation failed integrity or completeness assertions');
    }
  } finally {
    stopping = true;
    await env.stop();
  }
}

main().catch((err) => {
  console.error('SIMULATION FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
