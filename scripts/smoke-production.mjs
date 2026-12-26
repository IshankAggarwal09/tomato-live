import { createHmac, randomUUID } from 'node:crypto';
import 'dotenv/config';
import {
  computeTestPositions,
  createRunId,
  generateIsolatedTestArea,
  pollOffersWithDeadline,
  requestJson,
} from './smoke-helpers.mjs';
import {
  filterMatchingOffers,
  finishSmokeCleanup,
  haversineMeters,
  SmokeFixtureRegistry,
  validateSharedRoute,
} from './smoke-batching-surge-helpers.mjs';

const KNOWN_FLAGS = new Set([
  '--with-eval',
  '--with-location',
  '--with-order',
  '--with-dispatch',
  '--with-expiry',
  '--with-tracking',
  '--with-support',
  '--require-ai',
  '--with-rate-limit',
  '--with-batching',
  '--with-surge',
]);
for (const arg of process.argv.slice(2)) {
  if (!KNOWN_FLAGS.has(arg)) {
    throw new Error(`Unknown CLI flag: ${arg}`);
  }
}

const baseUrl = (process.env.PROD_BASE_URL ?? 'https://tomato-live-ishank.vercel.app').replace(
  /\/+$/,
  '',
);
const withEval = process.argv.includes('--with-eval');
const withLocation = process.argv.includes('--with-location');
const withOrder = process.argv.includes('--with-order');
const withDispatch = process.argv.includes('--with-dispatch');
const withExpiry = process.argv.includes('--with-expiry');
const withTracking = process.argv.includes('--with-tracking');
const withSupport = process.argv.includes('--with-support');
const requireAi = process.argv.includes('--require-ai');
const withRateLimit = process.argv.includes('--with-rate-limit');
const withBatching = process.argv.includes('--with-batching');
const withSurge = process.argv.includes('--with-surge');

function createFixtureCleanupOps() {
  return {
    getOrder(order) {
      return requestJson(
        `${baseUrl}/api/orders/${order.orderId}`,
        { headers: { Authorization: `Bearer ${order.customerToken}` } },
        'cleanup(verify)',
        200,
      );
    },
    transition(order, status, token) {
      return requestJson(
        `${baseUrl}/api/orders/${order.orderId}/status`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            status,
            ...(status === 'CANCELLED' ? { reason: 'Smoke test cleanup' } : {}),
          }),
        },
        `cleanup(${status})`,
        200,
      );
    },
  };
}

async function checkEndpoint(path, expectedStatus, expectedContentType, checkBody) {
  const start = performance.now();
  const res = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(10000) });
  const ms = Math.round(performance.now() - start);
  const ct = res.headers.get('content-type') ?? '';
  const text = await res.text();

  if (res.status !== expectedStatus) {
    throw new Error(`${path}: expected ${expectedStatus}, got ${res.status}`);
  }
  if (expectedContentType && !ct.includes(expectedContentType)) {
    throw new Error(`${path}: expected content-type ${expectedContentType}, got ${ct}`);
  }
  if (checkBody) {
    checkBody(text);
  }
  console.log(`PASS ${path} -> ${res.status} (${ct.split(';')[0]}) [${ms}ms]`);
}

async function main() {
  await checkEndpoint('/', 200, 'application/json');
  await checkEndpoint('/healthz', 200, 'application/json');
  await checkEndpoint('/readyz', 200, 'application/json');
  await checkEndpoint('/openapi.json', 200, 'application/json', (t) => {
    const spec = JSON.parse(t);
    if (!spec.openapi || !spec.components?.securitySchemes?.bearerAuth) {
      throw new Error('OpenAPI spec missing bearerAuth');
    }
  });
  await checkEndpoint('/docs', 200, 'text/html');
  await checkEndpoint('/docs/', 200, 'text/html');
  await checkEndpoint('/swagger-assets/swagger-ui.css', 200, 'text/css', (t) => {
    if (t.includes('<!DOCTYPE html>')) throw new Error('HTML fallback detected for CSS');
  });
  await checkEndpoint('/swagger-assets/swagger-ui-bundle.js', 200, 'javascript', (t) => {
    if (t.includes('<!DOCTYPE html>')) throw new Error('HTML fallback detected for JS');
  });
  await checkEndpoint('/swagger-assets/swagger-ui-standalone-preset.js', 200, 'javascript');
  await checkEndpoint('/swagger-assets/swagger-init.js', 200, 'javascript');
  await checkEndpoint('/api/auth/me', 401, 'application/json');

  if (withEval) {
    const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (evalRes.status !== 200) {
      throw new Error(`POST /api/eval/actors failed with ${evalRes.status}`);
    }
    const data = await evalRes.json();
    if (
      data.riders?.length !== 2 ||
      data.restaurants?.length !== 1 ||
      data.customers?.length !== 2
    ) {
      throw new Error('Unexpected actor counts from /api/eval/actors');
    }
    for (const [role, token] of [
      ['RIDER', data.riders[0].token],
      ['RESTAURANT', data.restaurants[0].token],
      ['CUSTOMER', data.customers[0].token],
    ]) {
      const me = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (me.status !== 200) {
        throw new Error(`GET /api/auth/me failed for ${role}: ${me.status}`);
      }
      const meJson = await me.json();
      if (meJson.role !== role) {
        throw new Error(`Expected role ${role}, got ${meJson.role}`);
      }
    }
    console.log('PASS POST /api/eval/actors + GET /api/auth/me (RIDER, RESTAURANT, CUSTOMER)');
  }

  if (withLocation) {
    const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riders: 1,
        restaurants: 0,
        customers: 0,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (evalRes.status !== 200) throw new Error(`eval failed: ${evalRes.status}`);
    const { riders } = await evalRes.json();
    const locRes = await fetch(`${baseUrl}/api/riders/${riders[0].id}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${riders[0].token}`,
      },
      body: JSON.stringify({ lat: 28.614, lng: 77.2095 }),
      signal: AbortSignal.timeout(10000),
    });
    if (locRes.status !== 200) throw new Error(`location failed: ${locRes.status}`);
    const locJson = await locRes.json();
    if (!locJson.online) throw new Error('expected rider online=true');
    console.log('PASS POST /api/riders/:id/location (online: true)');
  }

  if (withOrder) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) throw new Error('PAYMENT_WEBHOOK_SECRET must be set for --with-order');

    const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (evalRes.status !== 200) throw new Error(`eval failed: ${evalRes.status}`);
    const { restaurants, customers } = await evalRes.json();
    const restId = restaurants[0].id;
    const restToken = restaurants[0].token;
    const custToken = customers[0].token;

    const menuRes = await fetch(`${baseUrl}/api/restaurants/${restId}/menu`, {
      headers: { Authorization: `Bearer ${custToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (menuRes.status !== 200) throw new Error(`menu failed: ${menuRes.status}`);

    const idemKey = `smoke-${randomUUID()}`;
    const orderBody = JSON.stringify({
      restaurant_id: restId,
      items: [{ sku: 'ITEM-1', quantity: 2 }],
      delivery_location: { lat: 28.6139, lng: 77.209 },
    });
    const createRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${custToken}`,
        'Idempotency-Key': idemKey,
      },
      body: orderBody,
      signal: AbortSignal.timeout(10000),
    });
    if (createRes.status !== 201) throw new Error(`createOrder failed: ${createRes.status}`);
    const order = await createRes.json();

    const replayRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${custToken}`,
        'Idempotency-Key': idemKey,
      },
      body: orderBody,
      signal: AbortSignal.timeout(10000),
    });
    if (replayRes.status !== 200) throw new Error(`replay failed: ${replayRes.status}`);

    const unpaidAccept = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
      body: JSON.stringify({ status: 'ACCEPTED' }),
      signal: AbortSignal.timeout(10000),
    });
    if (unpaidAccept.status !== 409)
      throw new Error(`expected 409 unpaid, got ${unpaidAccept.status}`);

    const ts = Math.floor(Date.now() / 1000);
    const rawWebhook = JSON.stringify({
      id: `evt_smoke_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const v1 = createHmac('sha256', secret).update(`${ts}.${rawWebhook}`).digest('hex');
    const sigHeader = `t=${ts},v1=${v1}`;

    const payRes = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': sigHeader },
      body: rawWebhook,
      signal: AbortSignal.timeout(10000),
    });
    if (payRes.status !== 200) throw new Error(`webhook failed: ${payRes.status}`);

    const payReplay = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': sigHeader },
      body: rawWebhook,
      signal: AbortSignal.timeout(10000),
    });
    if (payReplay.status !== 409) throw new Error(`expected 409 replay, got ${payReplay.status}`);

    const acceptRes = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
      body: JSON.stringify({ status: 'ACCEPTED' }),
      signal: AbortSignal.timeout(10000),
    });
    if (acceptRes.status !== 200) throw new Error(`accept failed: ${acceptRes.status}`);

    const cancelRes = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
      body: JSON.stringify({ status: 'CANCELLED', reason: 'Smoke test cleanup' }),
      signal: AbortSignal.timeout(10000),
    });
    if (cancelRes.status !== 200) throw new Error(`cancel failed: ${cancelRes.status}`);
    console.log('PASS E2E Order + Payment + Accept + Cancel smoke test');
  }

  if (withDispatch) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) throw new Error('PAYMENT_WEBHOOK_SECRET must be set for --with-dispatch');

    const runId = createRunId();
    const center = generateIsolatedTestArea(0);
    const pos = computeTestPositions(center);

    const { body: evalData } = await requestJson(
      `${baseUrl}/api/eval/actors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: 2,
          restaurants: 1,
          customers: 1,
          near: center,
          rider_capacity: 2,
        }),
      },
      'evalActors(dispatch)',
      200,
      15000,
    );
    const { riders, restaurants, customers } = evalData;
    const [riderA, riderB] = riders;
    const restId = restaurants[0].id;
    const restToken = restaurants[0].token;
    const custToken = customers[0].token;

    const pingBoth = async () => {
      await Promise.all([
        requestJson(
          `${baseUrl}/api/riders/${riderA.id}/location`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${riderA.token}`,
            },
            body: JSON.stringify(pos.riderA),
          },
          'pingRiderA(dispatch)',
          200,
        ),
        requestJson(
          `${baseUrl}/api/riders/${riderB.id}/location`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${riderB.token}`,
            },
            body: JSON.stringify(pos.riderB),
          },
          'pingRiderB(dispatch)',
          200,
        ),
      ]);
    };

    await pingBoth();

    const idemKey = `dispatch-${runId}-${randomUUID()}`;
    const { body: order } = await requestJson(
      `${baseUrl}/api/orders`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${custToken}`,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          restaurant_id: restId,
          items: [{ sku: 'ITEM-1', quantity: 1 }],
          delivery_location: pos.delivery,
        }),
      },
      'createOrder(dispatch)',
      201,
    );

    const ts = Math.floor(Date.now() / 1000);
    const rawWebhook = JSON.stringify({
      id: `evt_disp_${runId}_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const v1 = createHmac('sha256', secret).update(`${ts}.${rawWebhook}`).digest('hex');
    await requestJson(
      `${baseUrl}/api/payments/webhook`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
        body: rawWebhook,
      },
      'paymentWebhook(dispatch)',
      200,
    );

    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'ACCEPTED' }),
      },
      'acceptOrder(dispatch)',
      200,
    );

    const readyStart = performance.now();
    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'READY' }),
      },
      'readyOrder(dispatch)',
      200,
    );

    const pollResult = await pollOffersWithDeadline({
      baseUrl,
      orderId: order.id,
      riderA,
      riderB,
      deadlineMs: 15000,
      pollIntervalMs: 500,
      pingFn: pingBoth,
    });

    if (pollResult.classification !== 'OFFER_CREATED_FOR_EXPECTED_RIDER') {
      throw new Error(
        `Dispatch failed (${pollResult.classification}) runId=${runId} orderId=${order.id} riderA=${riderA.id} riderB=${riderB.id} selected=${pollResult.selectedRider} elapsedMs=${pollResult.elapsedMs}`,
      );
    }

    const offerLatencyMs = Math.round(performance.now() - readyStart);
    const offerA = pollResult.offer;

    await requestJson(
      `${baseUrl}/api/riders/${riderA.id}/offers/${offerA.offer_id}/accept`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${riderA.token}` },
      },
      'acceptOffer(dispatch)',
      200,
    );

    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderA.token}` },
        body: JSON.stringify({ status: 'PICKED_UP' }),
      },
      'pickupOrder(dispatch)',
      200,
    );

    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderA.token}` },
        body: JSON.stringify({ status: 'DELIVERED' }),
      },
      'deliverOrder(dispatch)',
      200,
    );

    const { body: finalOrder } = await requestJson(
      `${baseUrl}/api/orders/${order.id}`,
      { headers: { Authorization: `Bearer ${custToken}` } },
      'getFinalOrder(dispatch)',
      200,
    );
    if (finalOrder.status !== 'DELIVERED') {
      throw new Error(`Expected DELIVERED, got ${finalOrder.status}`);
    }

    console.log(
      `PASS Production Async Dispatch E2E (runId: ${runId}, orderId: ${order.id}, selected: riderA=${riderA.id}, offer latency: ${offerLatencyMs}ms, DELIVERED)`,
    );
  }

  if (withExpiry) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) throw new Error('PAYMENT_WEBHOOK_SECRET must be set for --with-expiry');

    const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.48, lng: 77.12 },
        rider_capacity: 1,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (evalRes.status !== 200) throw new Error(`eval failed: ${evalRes.status}`);
    const { riders, restaurants, customers } = await evalRes.json();
    const [riderA, riderB] = riders;
    const restId = restaurants[0].id;
    const restToken = restaurants[0].token;
    const custToken = customers[0].token;

    const pingRiders = async () => {
      await Promise.all([
        fetch(`${baseUrl}/api/riders/${riderA.id}/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderA.token}` },
          body: JSON.stringify({ lat: 28.48, lng: 77.12 }),
          signal: AbortSignal.timeout(10000),
        }),
        fetch(`${baseUrl}/api/riders/${riderB.id}/location`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderB.token}` },
          body: JSON.stringify({ lat: 28.49, lng: 77.13 }),
          signal: AbortSignal.timeout(10000),
        }),
      ]);
    };

    await pingRiders();
    const pingTimer = setInterval(() => void pingRiders(), 5000);

    try {
      const createRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${custToken}`,
          'Idempotency-Key': `expiry-${randomUUID()}`,
        },
        body: JSON.stringify({
          restaurant_id: restId,
          items: [{ sku: 'ITEM-1', quantity: 1 }],
          delivery_location: { lat: 28.48, lng: 77.12 },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (createRes.status !== 201) throw new Error(`createOrder failed: ${createRes.status}`);
      const order = await createRes.json();

      const ts = Math.floor(Date.now() / 1000);
      const rawWebhook = JSON.stringify({
        id: `evt_exp_${randomUUID()}`,
        type: 'payment.succeeded',
        data: { order_id: order.id, amount: order.total },
      });
      const v1 = createHmac('sha256', secret).update(`${ts}.${rawWebhook}`).digest('hex');
      const payRes = await fetch(`${baseUrl}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
        body: rawWebhook,
        signal: AbortSignal.timeout(10000),
      });
      if (payRes.status !== 200) throw new Error(`webhook failed: ${payRes.status}`);

      await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'ACCEPTED' }),
        signal: AbortSignal.timeout(10000),
      });

      const readyStart = performance.now();
      const readyRes = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'READY' }),
        signal: AbortSignal.timeout(10000),
      });
      if (readyRes.status !== 200) throw new Error(`READY failed: ${readyRes.status}`);

      let offerA;
      for (let i = 0; i < 15; i++) {
        const resA = await fetch(`${baseUrl}/api/riders/${riderA.id}/offers`, {
          headers: { Authorization: `Bearer ${riderA.token}` },
          signal: AbortSignal.timeout(10000),
        });
        const jsonA = await resA.json();
        offerA = jsonA.offers?.find((o) => o.order_id === order.id);
        if (offerA) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (!offerA) throw new Error('Rider A did not receive initial offer within 15s');
      const firstOfferMs = Math.round(performance.now() - readyStart);
      const firstOfferObservedAt = performance.now();

      let offerB;
      const reassignDeadline = performance.now() + 45000;
      while (performance.now() < reassignDeadline) {
        const resB = await fetch(`${baseUrl}/api/riders/${riderB.id}/offers`, {
          headers: { Authorization: `Bearer ${riderB.token}` },
          signal: AbortSignal.timeout(10000),
        });
        const jsonB = await resB.json();
        offerB = jsonB.offers?.find((o) => o.order_id === order.id);
        if (offerB) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!offerB) throw new Error('Rider B did not receive replacement offer within 45s');
      const reassignMs = Math.round(performance.now() - firstOfferObservedAt);

      const lateRes = await fetch(
        `${baseUrl}/api/riders/${riderA.id}/offers/${offerA.offer_id}/accept`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${riderA.token}` },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (lateRes.status !== 409)
        throw new Error(`expected 409 late accept, got ${lateRes.status}`);

      const acceptB = await fetch(
        `${baseUrl}/api/riders/${riderB.id}/offers/${offerB.offer_id}/accept`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${riderB.token}` },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (acceptB.status !== 200) throw new Error(`accept B failed: ${acceptB.status}`);

      await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderB.token}` },
        body: JSON.stringify({ status: 'PICKED_UP' }),
        signal: AbortSignal.timeout(10000),
      });
      const deliverB = await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderB.token}` },
        body: JSON.stringify({ status: 'DELIVERED' }),
        signal: AbortSignal.timeout(10000),
      });
      if (deliverB.status !== 200) throw new Error(`deliver B failed: ${deliverB.status}`);

      console.log(
        `PASS Production 30s Expiry & Reassignment (firstOffer: ${firstOfferMs}ms, reassign: ${reassignMs}ms, lateAccept: 409, DELIVERED)`,
      );
    } finally {
      clearInterval(pingTimer);
    }
  }

  if (withTracking) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) throw new Error('PAYMENT_WEBHOOK_SECRET must be set for --with-tracking');

    const runId = createRunId();
    const center = generateIsolatedTestArea(2);
    const pos = computeTestPositions(center);
    const deliveryLoc = {
      lat: Number((center.lat + 0.03).toFixed(6)),
      lng: Number((center.lng + 0.03).toFixed(6)),
    };

    const { body: evalData } = await requestJson(
      `${baseUrl}/api/eval/actors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: 1,
          restaurants: 1,
          customers: 1,
          near: center,
          rider_capacity: 2,
        }),
      },
      'evalActors(tracking)',
      200,
      15000,
    );
    const rider = evalData.riders[0];
    const restId = evalData.restaurants[0].id;
    const restToken = evalData.restaurants[0].token;
    const custToken = evalData.customers[0].token;

    await requestJson(
      `${baseUrl}/api/riders/${rider.id}/location`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
        body: JSON.stringify(pos.riderA),
      },
      'pingRiderInitial(tracking)',
      200,
    );

    const { body: order } = await requestJson(
      `${baseUrl}/api/orders`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${custToken}`,
          'Idempotency-Key': `track-${runId}-${randomUUID()}`,
        },
        body: JSON.stringify({
          restaurant_id: restId,
          items: [{ sku: 'ITEM-1', quantity: 1 }],
          delivery_location: deliveryLoc,
        }),
      },
      'createOrder(tracking)',
      201,
    );

    const ts = Math.floor(Date.now() / 1000);
    const rawWebhook = JSON.stringify({
      id: `evt_trk_${runId}_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const v1 = createHmac('sha256', secret).update(`${ts}.${rawWebhook}`).digest('hex');
    await requestJson(
      `${baseUrl}/api/payments/webhook`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
        body: rawWebhook,
      },
      'paymentWebhook(tracking)',
      200,
    );

    const openSseStream = async (lastEventId) => {
      const ac = new AbortController();
      const headers = { Authorization: `Bearer ${custToken}` };
      if (lastEventId) headers['Last-Event-ID'] = lastEventId;
      const res = await fetch(`${baseUrl}/api/orders/${order.id}/track`, {
        headers,
        signal: ac.signal,
      });
      if (res.status !== 200 || !res.body) {
        throw new Error(`SSE track failed: ${res.status}`);
      }
      const events = [];
      let streamClosedNormally = false;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const readLoop = (async () => {
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              streamClosedNormally = true;
              break;
            }
            buf += decoder.decode(value, { stream: true });
            let sep;
            while ((sep = buf.indexOf('\n\n')) !== -1) {
              const rawFrame = buf.slice(0, sep);
              buf = buf.slice(sep + 2);
              let id = '';
              let evName = '';
              let dataStr = '';
              for (const line of rawFrame.split('\n')) {
                if (line.startsWith('id: ')) id = line.slice(4).trim();
                else if (line.startsWith('event: ')) evName = line.slice(7).trim();
                else if (line.startsWith('data: ')) dataStr = line.slice(6).trim();
              }
              if (evName && dataStr) {
                events.push({
                  id,
                  event: evName,
                  data: JSON.parse(dataStr),
                  receivedAt: performance.now(),
                });
              }
            }
          }
        } catch (err) {
          if (!ac.signal.aborted) throw err;
        }
      })();
      return {
        ac,
        events,
        readLoop,
        isClosedNormally: () => streamClosedNormally,
        waitFor: async (pred, timeoutMs = 15000, msg = 'SSE event timeout') => {
          const dl = performance.now() + timeoutMs;
          while (performance.now() < dl) {
            const found = events.find(pred);
            if (found) return found;
            await new Promise((r) => setTimeout(r, 100));
          }
          throw new Error(msg);
        },
      };
    };

    // Phase 1: Connect, verify snapshot, transition to ACCEPTED & READY, capture READY event ID, disconnect
    const stream1 = await openSseStream();
    await stream1.waitFor((e) => e.event === 'snapshot', 10000, 'Initial snapshot timeout');

    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'ACCEPTED' }),
      },
      'acceptOrder(tracking)',
      200,
    );
    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'READY' }),
      },
      'readyOrder(tracking)',
      200,
    );

    const readyEv = await stream1.waitFor(
      (e) => e.event === 'order_status' && e.data.status === 'READY',
      10000,
      'READY SSE event timeout',
    );
    const readyEventId = readyEv.id;
    stream1.ac.abort();
    await Promise.allSettled([stream1.readLoop]);

    // Phase 2: Wait for async dispatch while disconnected, accept offer
    let offer;
    const offerDeadline = performance.now() + 15000;
    while (performance.now() < offerDeadline) {
      const { body: oJson } = await requestJson(
        `${baseUrl}/api/riders/${rider.id}/offers`,
        { headers: { Authorization: `Bearer ${rider.token}` } },
        'pollOffers(tracking)',
        200,
      );
      offer = oJson.offers?.find((o) => o.order_id === order.id);
      if (offer) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!offer) throw new Error('Rider did not receive offer for tracking smoke');

    await requestJson(
      `${baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
      { method: 'POST', headers: { Authorization: `Bearer ${rider.token}` } },
      'acceptOffer(tracking)',
      200,
    );

    // Phase 3: Reconnect with Last-Event-ID and verify replayed rider_assigned
    const stream2 = await openSseStream(readyEventId);
    try {
      const replayedAssign = await stream2.waitFor(
        (e) => e.event === 'rider_assigned',
        10000,
        'Replayed rider_assigned timeout',
      );
      if (
        replayedAssign.data.order_id !== order.id ||
        replayedAssign.data.rider_id !== rider.id ||
        replayedAssign.data.status !== 'READY' ||
        replayedAssign.data.location !== null ||
        replayedAssign.data.eta_seconds !== null
      ) {
        throw new Error(
          `Invalid replayed rider_assigned payload: ${JSON.stringify(replayedAssign.data)}`,
        );
      }
      const snap2 = await stream2.waitFor(
        (e) => e.event === 'snapshot',
        10000,
        'Reconnect snapshot timeout',
      );
      if (snap2.data.rider_id !== rider.id) {
        throw new Error(`Reconnect snapshot missing rider_id: ${JSON.stringify(snap2.data)}`);
      }

      await requestJson(
        `${baseUrl}/api/orders/${order.id}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
          body: JSON.stringify({ status: 'PICKED_UP' }),
        },
        'pickupOrder(tracking)',
        200,
      );
      await stream2.waitFor(
        (e) => e.event === 'order_status' && e.data.status === 'PICKED_UP',
        10000,
        'PICKED_UP SSE event timeout',
      );

      // Phase 4: Send 5 distinct rider location updates ~5s apart approaching deliveryLoc
      const pingRows = [];
      for (let p = 1; p <= 5; p++) {
        const frac = p * 0.18;
        const sentLat = Number(
          (pos.riderA.lat + (deliveryLoc.lat - pos.riderA.lat) * frac).toFixed(6),
        );
        const sentLng = Number(
          (pos.riderA.lng + (deliveryLoc.lng - pos.riderA.lng) * frac).toFixed(6),
        );
        const sentAt = performance.now();

        await requestJson(
          `${baseUrl}/api/riders/${rider.id}/location`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
            body: JSON.stringify({ lat: sentLat, lng: sentLng }),
          },
          `ping${p}(tracking)`,
          200,
        );

        const locEv = await stream2.waitFor(
          (e) =>
            e.event === 'rider_location' &&
            e.data.location &&
            Math.abs(e.data.location.lat - sentLat) < 0.0001 &&
            Math.abs(e.data.location.lng - sentLng) < 0.0001,
          10000,
          `Ping ${p} rider_location SSE timeout`,
        );
        const latencyMs = Math.round(locEv.receivedAt - sentAt);
        pingRows.push({
          ping: p,
          sent: `${sentLat}, ${sentLng}`,
          received: `${locEv.data.location.lat}, ${locEv.data.location.lng}`,
          latencyMs,
          etaSeconds: locEv.data.eta_seconds,
          distanceMeters: locEv.data.distance_meters,
          result: 'PASS',
        });

        if (p < 5) await new Promise((r) => setTimeout(r, 4500));
      }

      if (pingRows[4].etaSeconds >= pingRows[0].etaSeconds) {
        throw new Error(
          `ETA did not decrease: ping1=${pingRows[0].etaSeconds}s ping5=${pingRows[4].etaSeconds}s`,
        );
      }

      await requestJson(
        `${baseUrl}/api/orders/${order.id}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
          body: JSON.stringify({ status: 'DELIVERED' }),
        },
        'deliverOrder(tracking)',
        200,
      );

      const delEv = await stream2.waitFor(
        (e) => e.event === 'delivered',
        10000,
        'delivered SSE timeout',
      );
      await Promise.race([stream2.readLoop, new Promise((r) => setTimeout(r, 5000))]);

      if (delEv.data.eta_seconds !== 0 || delEv.data.location !== null) {
        throw new Error(`Invalid delivered payload: ${JSON.stringify(delEv.data)}`);
      }
      if (!stream2.isClosedNormally()) {
        throw new Error('SSE stream did not close normally after delivered event');
      }

      const assignCount = stream2.events.filter((e) => e.event === 'rider_assigned').length;
      const etaCount = stream2.events.filter((e) => e.event === 'eta_updated').length;
      const delCount = stream2.events.filter((e) => e.event === 'delivered').length;
      const names = stream2.events.map((e) => e.event);

      console.log('TRACKING_5_PING_TABLE:', JSON.stringify(pingRows));
      console.log(
        `PASS Production SSE Tracking E2E (readyId: ${readyEventId}, replayedAssignId: ${replayedAssign.id}, assignCount: ${assignCount}, matchedPings: ${pingRows.length}, etaUpdates: ${etaCount}, deliveredCount: ${delCount}, events: ${names.join(' -> ')})`,
      );
    } finally {
      stream2.ac.abort();
      await Promise.allSettled([stream2.readLoop]);
    }
  }

  if (withSupport) {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) throw new Error('PAYMENT_WEBHOOK_SECRET must be set for --with-support');

    const runId = createRunId();
    const center = generateIsolatedTestArea(3);
    const pos = computeTestPositions(center);
    const deliveryLoc = {
      lat: Number((center.lat + 0.02).toFixed(6)),
      lng: Number((center.lng + 0.02).toFixed(6)),
    };

    const { body: evalData } = await requestJson(
      `${baseUrl}/api/eval/actors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: 1,
          restaurants: 1,
          customers: 2,
          near: center,
          rider_capacity: 2,
        }),
      },
      'evalActors(support)',
      200,
      15000,
    );
    const rider = evalData.riders[0];
    const restId = evalData.restaurants[0].id;
    const restToken = evalData.restaurants[0].token;
    const cust1Token = evalData.customers[0].token;
    const cust2Token = evalData.customers[1].token;

    await requestJson(
      `${baseUrl}/api/riders/${rider.id}/location`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
        body: JSON.stringify(pos.riderA),
      },
      'pingRiderInitial(support)',
      200,
    );

    const { body: order } = await requestJson(
      `${baseUrl}/api/orders`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cust1Token}`,
          'Idempotency-Key': `supp-${runId}-${randomUUID()}`,
        },
        body: JSON.stringify({
          restaurant_id: restId,
          items: [{ sku: 'ITEM-1', quantity: 1 }],
          delivery_location: deliveryLoc,
        }),
      },
      'createOrder(support)',
      201,
    );

    const supportRows = [];
    const askAndRecord = async (question, expectedStatus) => {
      const { body: orderState } = await requestJson(
        `${baseUrl}/api/orders/${order.id}`,
        { headers: { Authorization: `Bearer ${cust1Token}` } },
        `getOrderBeforeSupport(${question})`,
        200,
      );
      const actualStatus = orderState.status;
      if (actualStatus !== expectedStatus) {
        throw new Error(`Expected order status ${expectedStatus}, got ${actualStatus}`);
      }

      const { body, elapsedMs } = await requestJson(
        `${baseUrl}/api/support/ask`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cust1Token}` },
          body: JSON.stringify({ order_id: order.id, question }),
        },
        `askSupport(${question})`,
        200,
        15000,
      );
      if (body.status !== actualStatus) {
        throw new Error(`Support status ${body.status} != actual ${actualStatus}`);
      }
      if (requireAi && body.mode !== 'ai') {
        throw new Error(`--require-ai failed for "${question}": got mode=${body.mode}`);
      }
      supportRows.push({
        question,
        actualStatus,
        returnedStatus: body.status,
        mode: body.mode,
        tools: body.tools_used,
        eta: body.eta_seconds,
        delay: body.delay_reason,
        latencyMs: elapsedMs,
        result: 'PASS',
      });
      return body;
    };

    // 1. Unpaid order -> PAYMENT_PENDING
    const unpaidRes = await askAndRecord('Why is my order late?', 'PLACED');
    if (unpaidRes.delay_reason !== 'PAYMENT_PENDING' || unpaidRes.eta_seconds !== null) {
      throw new Error(`Unexpected unpaid support response: ${JSON.stringify(unpaidRes)}`);
    }

    // 2. Pay, ACCEPTED, READY, dispatch, accept, PICKED_UP + location
    const ts = Math.floor(Date.now() / 1000);
    const rawWebhook = JSON.stringify({
      id: `evt_supp_${runId}_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const v1 = createHmac('sha256', secret).update(`${ts}.${rawWebhook}`).digest('hex');
    await requestJson(
      `${baseUrl}/api/payments/webhook`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
        body: rawWebhook,
      },
      'paymentWebhook(support)',
      200,
    );
    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'ACCEPTED' }),
      },
      'acceptOrder(support)',
      200,
    );
    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${restToken}` },
        body: JSON.stringify({ status: 'READY' }),
      },
      'readyOrder(support)',
      200,
    );

    let offer;
    const dl = performance.now() + 15000;
    while (performance.now() < dl) {
      const { body: oJson } = await requestJson(
        `${baseUrl}/api/riders/${rider.id}/offers`,
        { headers: { Authorization: `Bearer ${rider.token}` } },
        'pollOffers(support)',
        200,
      );
      offer = oJson.offers?.find((o) => o.order_id === order.id);
      if (offer) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!offer) throw new Error('Rider did not receive offer for support smoke');

    await requestJson(
      `${baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
      { method: 'POST', headers: { Authorization: `Bearer ${rider.token}` } },
      'acceptOffer(support)',
      200,
    );
    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
        body: JSON.stringify({ status: 'PICKED_UP' }),
      },
      'pickupOrder(support)',
      200,
    );
    await requestJson(
      `${baseUrl}/api/riders/${rider.id}/location`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
        body: JSON.stringify({ lat: center.lat + 0.01, lng: center.lng + 0.01 }),
      },
      'pingRiderPickedUp(support)',
      200,
    );

    const pickedUpWhere = await askAndRecord('Where is my order?', 'PICKED_UP');
    if (typeof pickedUpWhere.eta_seconds !== 'number' || pickedUpWhere.eta_seconds <= 0) {
      throw new Error(`Expected positive ETA for PICKED_UP, got ${pickedUpWhere.eta_seconds}`);
    }
    await askAndRecord('Why is my order late?', 'PICKED_UP');

    // 3. Deliver
    await requestJson(
      `${baseUrl}/api/orders/${order.id}/status`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
        body: JSON.stringify({ status: 'DELIVERED' }),
      },
      'deliverOrder(support)',
      200,
    );
    const deliveredRes = await askAndRecord('Where is my order?', 'DELIVERED');
    if (deliveredRes.eta_seconds !== 0) {
      throw new Error(`Expected ETA 0 for DELIVERED, got ${deliveredRes.eta_seconds}`);
    }

    // 4. Cross-customer 403 & unauthenticated 401
    await requestJson(
      `${baseUrl}/api/support/ask`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cust2Token}` },
        body: JSON.stringify({ order_id: order.id, question: 'Where is my order?' }),
      },
      'crossCustomer(support)',
      403,
    );
    await requestJson(
      `${baseUrl}/api/support/ask`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: order.id, question: 'Where is my order?' }),
      },
      'unauthenticated(support)',
      401,
    );

    console.log('SUPPORT_SMOKE_TABLE:', JSON.stringify(supportRows));
    console.log(`PASS Production M7 AI Support E2E (runId: ${runId}, orderId: ${order.id})`);
  }

  if (withRateLimit) {
    const center = generateIsolatedTestArea(4);
    const { body: evalData } = await requestJson(
      `${baseUrl}/api/eval/actors`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          riders: 0,
          restaurants: 0,
          customers: 2,
          near: center,
          rider_capacity: 2,
        }),
      },
      'evalActors(rateLimit)',
      200,
      15000,
    );
    const custAToken = evalData.customers[0].token;
    const custBToken = evalData.customers[1].token;

    for (let i = 1; i <= 10; i++) {
      await requestJson(
        `${baseUrl}/api/auth/me`,
        { headers: { Authorization: `Bearer ${custAToken}` } },
        `rateLimitAllowed(${i})`,
        200,
      );
    }

    const limitedRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${custAToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (limitedRes.status !== 429) {
      throw new Error(`Expected 429 on 11th request, got ${limitedRes.status}`);
    }
    const limitedBody = await limitedRes.json();
    if (limitedBody?.error?.code !== 'RATE_LIMIT_EXCEEDED') {
      throw new Error(`Expected RATE_LIMIT_EXCEEDED, got ${JSON.stringify(limitedBody)}`);
    }
    if (limitedRes.headers.get('x-ratelimit-remaining') !== '0') {
      throw new Error('Expected X-RateLimit-Remaining=0');
    }

    await requestJson(
      `${baseUrl}/api/auth/me`,
      { headers: { Authorization: `Bearer ${custBToken}` } },
      'rateLimitActorBIsolation',
      200,
    );

    console.log(
      'PASS Production Distributed Rate Limiting (10x 200 -> 429 RATE_LIMIT_EXCEEDED, Actor B 200)',
    );
  }

  if (withBatching) {
    const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new Error('PAYMENT_WEBHOOK_SECRET is required for --with-batching');
    }
    const batchRegistry = new SmokeFixtureRegistry(createRunId());
    let batchingError = null;
    try {
      const center = generateIsolatedTestArea(5);
      const { body: evalData } = await requestJson(
        `${baseUrl}/api/eval/actors`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            riders: 1,
            restaurants: 1,
            customers: 2,
            near: center,
            rider_capacity: 2,
          }),
        },
        'evalActors(batching)',
        200,
        15000,
      );

      const rider = evalData.riders[0];
      const rest = evalData.restaurants[0];
      const customers = evalData.customers;
      batchRegistry.registerActors({ restaurantToken: rest.token, riderToken: rider.token });

      await requestJson(
        `${baseUrl}/api/riders/${rider.id}/location`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
          body: JSON.stringify({ lat: center.lat, lng: center.lng }),
        },
        'riderLocation(batching)',
        200,
      );

      const { body: menu } = await requestJson(
        `${baseUrl}/api/restaurants/${rest.id}/menu`,
        { headers: { Authorization: `Bearer ${customers[0].token}` } },
        'menu(batching)',
        200,
      );
      const itemId = menu.items[0].id;

      const orderIds = [];
      for (let i = 0; i < 2; i++) {
        const { body: order } = await requestJson(
          `${baseUrl}/api/orders`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${customers[i].token}`,
              'Idempotency-Key': `prod-batch-${Date.now()}-${i}`,
            },
            body: JSON.stringify({
              restaurant_id: rest.id,
              items: [{ menu_item_id: itemId, quantity: 1 }],
              delivery_location: {
                lat: center.lat + 0.002 + i * 0.0005,
                lng: center.lng + 0.002 + i * 0.0005,
              },
            }),
          },
          `createOrder(batching-${i})`,
          201,
        );
        orderIds.push(order.id);
        batchRegistry.registerOrder(order.id, customers[i].token, 'PLACED');

        const whBody = {
          id: `prod-batch-evt-${Date.now()}-${i}`,
          type: 'payment.succeeded',
          data: { order_id: order.id, amount: order.total },
        };
        const ts = Math.floor(Date.now() / 1000);
        const payload = JSON.stringify(whBody);
        const sig = createHmac('sha256', webhookSecret).update(`${ts}.${payload}`).digest('hex');
        await requestJson(
          `${baseUrl}/api/payments/webhook`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${sig}` },
            body: payload,
          },
          `webhook(batching-${i})`,
          200,
        );

        await requestJson(
          `${baseUrl}/api/orders/${order.id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rest.token}` },
            body: JSON.stringify({ status: 'ACCEPTED' }),
          },
          `acceptOrder(batching-${i})`,
          200,
        );
        batchRegistry.updateOrderStatus(order.id, 'ACCEPTED');
        await requestJson(
          `${baseUrl}/api/orders/${order.id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rest.token}` },
            body: JSON.stringify({ status: 'READY' }),
          },
          `readyOrder(batching-${i})`,
          200,
        );
        batchRegistry.updateOrderStatus(order.id, 'READY');
      }

      const acceptedOrderIds = new Set();
      for (let attempt = 0; attempt < 25 && acceptedOrderIds.size < 2; attempt++) {
        await new Promise((r) => setTimeout(r, 1000));
        const { body: offersData } = await requestJson(
          `${baseUrl}/api/riders/${rider.id}/offers`,
          { headers: { Authorization: `Bearer ${rider.token}` } },
          'pollOffers(batching)',
          200,
        );
        for (const offer of filterMatchingOffers(offersData?.offers, orderIds, acceptedOrderIds)) {
          await requestJson(
            `${baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${rider.token}` },
            },
            'acceptOffer(batching)',
            200,
          );
          acceptedOrderIds.add(offer.order_id);
        }
      }
      if (acceptedOrderIds.size !== 2) {
        throw new Error(`Expected 2 accepted batched offers, got ${acceptedOrderIds.size}`);
      }

      let route = (
        await requestJson(
          `${baseUrl}/api/riders/${rider.id}/route`,
          { headers: { Authorization: `Bearer ${rider.token}` } },
          'getRoute(batching)',
          200,
        )
      ).body;
      const initialSeq = validateSharedRoute(route, orderIds[0], orderIds[1]);
      const executedSeq = [];
      const pickedUp = new Set();

      while (route.stops.length > 0) {
        const stop = route.stops[0];
        executedSeq.push(`${stop.type}-${stop.order_id === orderIds[0] ? 'A' : 'B'}`);
        await requestJson(
          `${baseUrl}/api/riders/${rider.id}/location`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
            body: JSON.stringify({ lat: stop.location.lat, lng: stop.location.lng }),
          },
          `moveRider(${stop.type})`,
          200,
        );
        const nextStatus = stop.type === 'PICKUP' ? 'PICKED_UP' : 'DELIVERED';
        if (nextStatus === 'DELIVERED' && pickedUp.size < 2) {
          throw new Error('Expected both orders to be PICKED_UP before first DELIVERY');
        }
        await requestJson(
          `${baseUrl}/api/orders/${stop.order_id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
            body: JSON.stringify({ status: nextStatus }),
          },
          `transition(${nextStatus})`,
          200,
        );
        batchRegistry.updateOrderStatus(stop.order_id, nextStatus);
        if (nextStatus === 'PICKED_UP') {
          pickedUp.add(stop.order_id);
        }
        route = (
          await requestJson(
            `${baseUrl}/api/riders/${rider.id}/route`,
            { headers: { Authorization: `Bearer ${rider.token}` } },
            'getRoute(batching-step)',
            200,
          )
        ).body;
      }

      if (route.active_orders !== 0 || route.stops.length !== 0) {
        throw new Error(`Expected empty final route, got ${JSON.stringify(route)}`);
      }
      console.log(
        `PASS Production Two-Order Shared Route (planned=${initialSeq.join(' -> ')}, executed=${executedSeq.join(' -> ')}, bothPickedUp=true, delivered=2/2, finalActive=0)`,
      );
    } catch (err) {
      batchingError = err;
    }
    await finishSmokeCleanup(batchRegistry, createFixtureCleanupOps(), batchingError);
  }

  if (withSurge) {
    const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new Error('PAYMENT_WEBHOOK_SECRET is required for --with-surge');
    }
    const registry = new SmokeFixtureRegistry(createRunId());
    let surgeError = null;
    try {
      const center = generateIsolatedTestArea(6);
      const { body: evalData } = await requestJson(
        `${baseUrl}/api/eval/actors`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            riders: 1,
            restaurants: 1,
            customers: 2,
            near: center,
            rider_capacity: 2,
          }),
        },
        'evalActors(surge)',
        200,
        15000,
      );

      const rider = evalData.riders[0];
      const rest = evalData.restaurants[0];
      const customers = evalData.customers;
      registry.registerActors({ restaurantToken: rest.token, riderToken: rider.token });
      const outerLat = center.lat + 0.054;
      const outerLng = center.lng;

      // Position rider ~6000m north (outside 5000m base radius, inside 7500m surge radius)
      await requestJson(
        `${baseUrl}/api/riders/${rider.id}/location`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
          body: JSON.stringify({ lat: outerLat, lng: outerLng }),
        },
        'riderLocation(surge-outer)',
        200,
      );

      const { body: menu } = await requestJson(
        `${baseUrl}/api/restaurants/${rest.id}/menu`,
        { headers: { Authorization: `Bearer ${customers[0].token}` } },
        'menu(surge)',
        200,
      );
      const itemId = menu.items[0].id;

      const orderIds = [];
      for (let i = 0; i < 2; i++) {
        const { body: order } = await requestJson(
          `${baseUrl}/api/orders`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${customers[i].token}`,
              'Idempotency-Key': `prod-surge-${Date.now()}-${i}`,
            },
            body: JSON.stringify({
              restaurant_id: rest.id,
              items: [{ menu_item_id: itemId, quantity: 1 }],
              delivery_location: { lat: center.lat + 0.002, lng: center.lng + 0.002 },
            }),
          },
          `createOrder(surge-${i})`,
          201,
        );
        orderIds.push(order.id);
        registry.registerOrder(order.id, customers[i].token, 'PLACED');

        const whBody = {
          id: `prod-surge-evt-${Date.now()}-${i}`,
          type: 'payment.succeeded',
          data: { order_id: order.id, amount: order.total },
        };
        const ts = Math.floor(Date.now() / 1000);
        const payload = JSON.stringify(whBody);
        const sig = createHmac('sha256', webhookSecret).update(`${ts}.${payload}`).digest('hex');
        await requestJson(
          `${baseUrl}/api/payments/webhook`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${sig}` },
            body: payload,
          },
          `webhook(surge-${i})`,
          200,
        );

        await requestJson(
          `${baseUrl}/api/orders/${order.id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rest.token}` },
            body: JSON.stringify({ status: 'ACCEPTED' }),
          },
          `acceptOrder(surge-${i})`,
          200,
        );
        registry.updateOrderStatus(order.id, 'ACCEPTED');
        await requestJson(
          `${baseUrl}/api/orders/${order.id}/status`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rest.token}` },
            body: JSON.stringify({ status: 'READY' }),
          },
          `readyOrder(surge-${i})`,
          200,
        );
        registry.updateOrderStatus(order.id, 'READY');
      }

      const acceptedOrderIds = new Set();
      for (let attempt = 0; attempt < 25 && acceptedOrderIds.size < 1; attempt++) {
        await new Promise((r) => setTimeout(r, 1000));
        const { body: offersData } = await requestJson(
          `${baseUrl}/api/riders/${rider.id}/offers`,
          { headers: { Authorization: `Bearer ${rider.token}` } },
          'pollOffers(surge-outer)',
          200,
        );
        for (const offer of filterMatchingOffers(offersData?.offers, orderIds, acceptedOrderIds)) {
          await requestJson(
            `${baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${rider.token}` },
            },
            'acceptOffer(surge-outer)',
            200,
          );
          acceptedOrderIds.add(offer.order_id);
        }
      }
      if (acceptedOrderIds.size === 0) {
        throw new Error('Expected at least 1 surge-expanded offer to be accepted');
      }

      const initialRoute = (
        await requestJson(
          `${baseUrl}/api/riders/${rider.id}/route`,
          { headers: { Authorization: `Bearer ${rider.token}` } },
          'getRoute(surge-distance)',
          200,
        )
      ).body;
      const pickupStop = initialRoute.stops.find((s) => s.type === 'PICKUP');
      if (
        !pickupStop?.location ||
        !Number.isFinite(pickupStop.location.lat) ||
        !Number.isFinite(pickupStop.location.lng)
      ) {
        throw new Error('Missing valid pickup location in initial surge route');
      }
      const measuredDistanceMeters = Math.round(
        haversineMeters(outerLat, outerLng, pickupStop.location.lat, pickupStop.location.lng),
      );
      if (
        !Number.isFinite(measuredDistanceMeters) ||
        measuredDistanceMeters <= 5000 ||
        measuredDistanceMeters > 7500
      ) {
        throw new Error(
          `Expected outer rider distance in (5000, 7500]m, got ${measuredDistanceMeters}m`,
        );
      }

      // Move rider inside normal radius so remaining order can be dispatched and all orders delivered
      await requestJson(
        `${baseUrl}/api/riders/${rider.id}/location`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
          body: JSON.stringify({ lat: center.lat, lng: center.lng }),
        },
        'riderLocation(surge-inner)',
        200,
      );

      const deliverCurrentRoute = async () => {
        let r = (
          await requestJson(
            `${baseUrl}/api/riders/${rider.id}/route`,
            { headers: { Authorization: `Bearer ${rider.token}` } },
            'getRoute(surge-deliver)',
            200,
          )
        ).body;
        while (r.stops.length > 0) {
          const stop = r.stops[0];
          await requestJson(
            `${baseUrl}/api/riders/${rider.id}/location`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${rider.token}`,
              },
              body: JSON.stringify({ lat: stop.location.lat, lng: stop.location.lng }),
            },
            `moveRider(surge-${stop.type})`,
            200,
          );
          const nextStatus = stop.type === 'PICKUP' ? 'PICKED_UP' : 'DELIVERED';
          await requestJson(
            `${baseUrl}/api/orders/${stop.order_id}/status`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${rider.token}`,
              },
              body: JSON.stringify({ status: nextStatus }),
            },
            `transition(surge-${nextStatus})`,
            200,
          );
          registry.updateOrderStatus(stop.order_id, nextStatus);
          r = (
            await requestJson(
              `${baseUrl}/api/riders/${rider.id}/route`,
              { headers: { Authorization: `Bearer ${rider.token}` } },
              'getRoute(surge-step)',
              200,
            )
          ).body;
        }
      };

      await deliverCurrentRoute();

      // Poll & deliver remaining order if not yet accepted
      for (let attempt = 0; attempt < 20 && acceptedOrderIds.size < 2; attempt++) {
        await new Promise((r) => setTimeout(r, 1000));
        const { body: offersData } = await requestJson(
          `${baseUrl}/api/riders/${rider.id}/offers`,
          { headers: { Authorization: `Bearer ${rider.token}` } },
          'pollOffers(surge-remaining)',
          200,
        );
        for (const offer of filterMatchingOffers(offersData?.offers, orderIds, acceptedOrderIds)) {
          await requestJson(
            `${baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${rider.token}` },
            },
            'acceptOffer(surge-remaining)',
            200,
          );
          acceptedOrderIds.add(offer.order_id);
        }
      }
      await deliverCurrentRoute();

      for (let i = 0; i < 2; i++) {
        const { body: ord } = await requestJson(
          `${baseUrl}/api/orders/${orderIds[i]}`,
          { headers: { Authorization: `Bearer ${customers[i].token}` } },
          `verifyDelivered(surge-${i})`,
          200,
        );
        if (ord.status !== 'DELIVERED') {
          throw new Error(`Expected order ${orderIds[i]} to be DELIVERED, got ${ord.status}`);
        }
      }

      const finalRoute = (
        await requestJson(
          `${baseUrl}/api/riders/${rider.id}/route`,
          { headers: { Authorization: `Bearer ${rider.token}` } },
          'getFinalRoute(surge)',
          200,
        )
      ).body;
      if (finalRoute.active_orders !== 0 || finalRoute.stops.length !== 0) {
        throw new Error(`Expected empty final route, got ${JSON.stringify(finalRoute)}`);
      }

      console.log(
        `PASS Production Surge-Aware Assignment (outerDist=${measuredDistanceMeters}m, delivered=2/2, finalActive=0)`,
      );
    } catch (err) {
      surgeError = err;
    }
    await finishSmokeCleanup(registry, createFixtureCleanupOps(), surgeError);
  }
}

main().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.message : err);
  process.exit(1);
});
