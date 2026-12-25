import { createHmac, randomUUID } from 'node:crypto';
import 'dotenv/config';
import {
  computeTestPositions,
  createRunId,
  generateIsolatedTestArea,
  pollOffersWithDeadline,
  requestJson,
} from './smoke-helpers.mjs';

const KNOWN_FLAGS = new Set([
  '--with-eval',
  '--with-location',
  '--with-order',
  '--with-dispatch',
  '--with-expiry',
  '--with-tracking',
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

    const evalRes = await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.42, lng: 77.08 },
        rider_capacity: 2,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (evalRes.status !== 200) throw new Error(`eval failed: ${evalRes.status}`);
    const { riders, restaurants, customers } = await evalRes.json();
    const rider = riders[0];
    const restId = restaurants[0].id;
    const restToken = restaurants[0].token;
    const custToken = customers[0].token;

    const createRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${custToken}`,
        'Idempotency-Key': `track-${randomUUID()}`,
      },
      body: JSON.stringify({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.43, lng: 77.09 },
      }),
      signal: AbortSignal.timeout(10000),
    });
    const order = await createRes.json();

    const ts = Math.floor(Date.now() / 1000);
    const rawWebhook = JSON.stringify({
      id: `evt_trk_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const v1 = createHmac('sha256', secret).update(`${ts}.${rawWebhook}`).digest('hex');
    await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': `t=${ts},v1=${v1}` },
      body: rawWebhook,
      signal: AbortSignal.timeout(10000),
    });

    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/orders/${order.id}/track`, {
      headers: { Authorization: `Bearer ${custToken}` },
      signal: ac.signal,
    });
    if (sseRes.status !== 200) throw new Error(`SSE track failed: ${sseRes.status}`);

    const receivedEvents = [];
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const readLoop = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const frames = buf.split('\n\n');
          buf = frames.pop() ?? '';
          for (const f of frames) {
            const ev = f.split('\n').find((l) => l.startsWith('event: '));
            const dt = f.split('\n').find((l) => l.startsWith('data: '));
            if (ev && dt) {
              receivedEvents.push({ event: ev.slice(7), data: JSON.parse(dt.slice(6)) });
            }
          }
        }
      } catch {
        // aborted
      }
    })();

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

    let offer;
    for (let i = 0; i < 15; i++) {
      const oRes = await fetch(`${baseUrl}/api/riders/${rider.id}/offers`, {
        headers: { Authorization: `Bearer ${rider.token}` },
      });
      const oJson = await oRes.json();
      offer = oJson.offers?.find((o) => o.order_id === order.id);
      if (offer) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!offer) throw new Error('Rider did not receive offer for tracking smoke');

    await fetch(`${baseUrl}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rider.token}` },
    });
    await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
      body: JSON.stringify({ status: 'PICKED_UP' }),
    });
    await fetch(`${baseUrl}/api/riders/${rider.id}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
      body: JSON.stringify({ lat: 28.425, lng: 77.085 }),
    });
    await new Promise((r) => setTimeout(r, 3000));
    await fetch(`${baseUrl}/api/orders/${order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rider.token}` },
      body: JSON.stringify({ status: 'DELIVERED' }),
    });

    await Promise.race([readLoop, new Promise((r) => setTimeout(r, 5000))]);
    ac.abort();

    const names = receivedEvents.map((e) => e.event);
    if (!names.includes('snapshot') || !names.includes('delivered')) {
      throw new Error(`Missing expected SSE events: ${names.join(',')}`);
    }
    console.log(`PASS Production SSE Tracking E2E (events: ${names.join(' -> ')})`);
  }
}

main().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.message : err);
  process.exit(1);
});
