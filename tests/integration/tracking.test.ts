import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { processDueDispatchJobs } from '../../src/modules/dispatch/dispatch.service.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool, testDbUrl } = createSafeTestPool();
const webhookSecret = 'test-webhook-secret-at-least-32-chars';

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: 'integration-test-jwt-secret-at-least-32-chars',
  ENABLE_EVAL: 'true',
  PAYMENT_WEBHOOK_SECRET: webhookSecret,
  TRACKING_POLL_INTERVAL_MS: '150',
  TRACKING_MAX_STREAM_MS: '10000',
});

const app = createApp(env);
let server: Server;
let baseUrl: string;

function signWebhook(body: Record<string, unknown>, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const v1 = createHmac('sha256', webhookSecret).update(`${ts}.${raw}`).digest('hex');
  return { raw, header: `t=${ts},v1=${v1}` };
}

describe('M5 Real-Time SSE Order Tracking Integration Tests', () => {
  beforeAll(async () => {
    await runMigrations(pool, 'up');
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await cleanupTestDatabase(pool);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
    await closePool();
  });

  it('enforces auth, ownership, and streams snapshot -> rider_assigned -> rider_location -> delivered', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 2,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });

    const rider = evalRes.body.riders[0];
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const cust1Token = evalRes.body.customers[0].token as string;
    const cust2Token = evalRes.body.customers[1].token as string;

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${cust1Token}`)
      .set('Idempotency-Key', 'track-e2e-1')
      .send({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.625, lng: 77.22 },
      });
    const orderId = orderRes.body.id as string;

    // Unauthenticated & unrelated customer rejected before SSE headers
    expect((await request(app).get(`/api/orders/${orderId}/track`)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(`/api/orders/${orderId}/track`)
          .set('Authorization', `Bearer ${cust2Token}`)
      ).status,
    ).toBe(403);

    // Connect SSE stream
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/orders/${orderId}/track`, {
      headers: { Authorization: `Bearer ${cust1Token}` },
      signal: ac.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];

    const readLoop = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            if (frame.startsWith(':')) continue;
            const lines = frame.split('\n');
            const evLine = lines.find((l) => l.startsWith('event: '));
            const dataLine = lines.find((l) => l.startsWith('data: '));
            if (evLine && dataLine) {
              events.push({
                event: evLine.slice(7),
                data: JSON.parse(dataLine.slice(6)) as Record<string, unknown>,
              });
            }
          }
        }
      } catch {
        // aborted
      }
    })();

    // Pay, accept, mark READY, dispatch, accept offer, move rider, deliver
    const signed = signWebhook({
      id: 'evt_track_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 15000 },
    });
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signed.header)
      .send(signed.raw);
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'ACCEPTED' });
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'READY' });

    await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 10 });
    const offersRes = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set('Authorization', `Bearer ${rider.token}`);
    const offerId = offersRes.body.offers[0].offer_id as string;

    await request(app)
      .post(`/api/riders/${rider.id}/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${rider.token}`);

    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ status: 'PICKED_UP' });

    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ lat: 28.62, lng: 77.215 });

    await new Promise((r) => setTimeout(r, 250));

    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ status: 'DELIVERED' });

    await Promise.race([readLoop, new Promise((r) => setTimeout(r, 2000))]);
    ac.abort();

    const eventNames = events.map((e) => e.event);
    expect(eventNames[0]).toBe('snapshot');
    expect(eventNames).toContain('rider_assigned');
    expect(eventNames).toContain('rider_location');
    expect(eventNames).toContain('eta_updated');
    expect(eventNames).toContain('delivered');
    const deliveredEv = events.find((e) => e.event === 'delivered');
    expect(deliveredEv?.data.eta_seconds).toBe(0);
    expect(deliveredEv?.data.location).toBeNull();
  });

  it('replays historical status transitions without current coordinates on Last-Event-ID and ignores invalid Last-Event-ID', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'track-replay-1')
      .send({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.63, lng: 77.22 },
      });
    const orderId = orderRes.body.id as string;

    const signed = signWebhook({
      id: 'evt_track_replay_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 15000 },
    });
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signed.header)
      .send(signed.raw);
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'ACCEPTED' });
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'READY' });

    const res = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set('Authorization', `Bearer ${custToken}`)
      .set('Last-Event-ID', 'v1:r0:order_status')
      .buffer(true)
      .parse((resStream, cb) => {
        let raw = '';
        resStream.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8');
          if (raw.includes('event: snapshot')) {
            resStream.destroy();
            cb(null, raw);
          }
        });
      });

    expect(res.status).toBe(200);
    const bodyText = res.body as string;
    expect(bodyText).toContain('event: order_status');
    expect(bodyText).toContain('event: snapshot');
    expect(bodyText).toContain('"status":"ACCEPTED"');
    expect(bodyText).toContain('"status":"READY"');

    // Invalid Last-Event-ID should still return 200 with snapshot
    const invalidRes = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set('Authorization', `Bearer ${custToken}`)
      .set('Last-Event-ID', 'not-a-valid-id')
      .buffer(true)
      .parse((resStream, cb) => {
        let raw = '';
        resStream.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8');
          if (raw.includes('event: snapshot')) {
            resStream.destroy();
            cb(null, raw);
          }
        });
      });
    expect(invalidRes.status).toBe(200);
  });

  it('emits cancelled terminal event and closes stream', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 0,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const restId = evalRes.body.restaurants[0].id as string;
    const custToken = evalRes.body.customers[0].token as string;

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'track-cancel-1')
      .send({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.63, lng: 77.22 },
      });
    const orderId = orderRes.body.id as string;

    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ status: 'CANCELLED' });

    const res = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set('Authorization', `Bearer ${custToken}`);

    expect(res.status).toBe(200);
    expect(res.text).toContain('event: snapshot');
    expect(res.text).toContain('event: cancelled');
  });

  it('rejects invalid UUID, missing order, and unauthorized roles', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    const badUuid = await request(app)
      .get('/api/orders/not-a-uuid/track')
      .set('Authorization', `Bearer ${custToken}`);
    expect(badUuid.status).toBe(422);

    const missing = await request(app)
      .get('/api/orders/00000000-0000-4000-8000-000000000099/track')
      .set('Authorization', `Bearer ${custToken}`);
    expect(missing.status).toBe(404);

    const wrongRole = await request(app)
      .get('/api/orders/00000000-0000-4000-8000-000000000099/track')
      .set('Authorization', `Bearer ${restToken}`);
    expect(wrongRole.status).toBe(403);
  });

  it('reconstructs READY status when reconnecting after READY with missed RIDER_ASSIGNED', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const rider = evalRes.body.riders[0] as { id: string; token: string };
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ lat: 28.614, lng: 77.21 });

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'track-mid-replay-1')
      .send({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-1', quantity: 1 }],
        delivery_location: { lat: 28.63, lng: 77.22 },
      });
    const orderId = orderRes.body.id as string;

    const signed = signWebhook({
      id: 'evt_track_mid_replay_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 15000 },
    });
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signed.header)
      .send(signed.raw);
    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'ACCEPTED' });
    const readyRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'READY' });
    const readyVersion = readyRes.body.version as number;

    await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 10 });
    const offersRes = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set('Authorization', `Bearer ${rider.token}`);
    const offerId = offersRes.body.offers[0].offer_id as string;
    await request(app)
      .post(`/api/riders/${rider.id}/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${rider.token}`);

    const res = await request(app)
      .get(`/api/orders/${orderId}/track`)
      .set('Authorization', `Bearer ${custToken}`)
      .set('Last-Event-ID', `v${readyVersion}:r0:order_status`)
      .buffer(true)
      .parse((resStream, cb) => {
        let raw = '';
        resStream.on('data', (chunk: Buffer) => {
          raw += chunk.toString('utf8');
          if (raw.includes('event: snapshot')) {
            resStream.destroy();
            cb(null, raw);
          }
        });
      });

    expect(res.status).toBe(200);
    const bodyText = res.body as string;
    expect(bodyText).toContain('event: rider_assigned');
    expect(bodyText).toContain('"status":"READY"');
  });
});
