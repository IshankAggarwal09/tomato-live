import { createHmac } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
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
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: '300',
});

const app = createApp(env);

function signWebhook(body: Record<string, unknown>, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const v1 = createHmac('sha256', webhookSecret).update(`${ts}.${raw}`).digest('hex');
  return { raw, header: `t=${ts},v1=${v1}` };
}

describe('M2 Orders & M6 Payment Webhooks Integration + Concurrency Tests', () => {
  beforeAll(async () => {
    await runMigrations(pool, 'up');
  });

  beforeEach(async () => {
    await cleanupTestDatabase(pool);
  });

  afterAll(async () => {
    await pool.end();
    await closePool();
  });

  it('completes full order lifecycle, menu discovery, idempotent replay, and payment webhook', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const custToken = evalRes.body.customers[0].token as string;
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;

    // Menu discovery
    const menuRes = await request(app)
      .get(`/api/restaurants/${restId}/menu`)
      .set('Authorization', `Bearer ${custToken}`);
    expect(menuRes.status).toBe(200);
    expect(menuRes.body.items).toHaveLength(2);

    // Create order (2 * 15000 + 1 * 5000 = 35000)
    const orderPayload = {
      restaurant_id: restId,
      items: [
        { sku: 'ITEM-1', quantity: 2 },
        { sku: 'ITEM-2', quantity: 1 },
      ],
      delivery_location: { lat: 28.6139, lng: 77.209 },
    };
    const createRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'idem-e2e-1')
      .send(orderPayload);
    expect(createRes.status).toBe(201);
    expect(createRes.body.total).toBe(35000);
    expect(createRes.body.status).toBe('PLACED');
    const orderId = createRes.body.id as string;

    // Idempotent replay with same key + payload
    const replayRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'idem-e2e-1')
      .send(orderPayload);
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers['x-idempotent-replay']).toBe('true');
    expect(replayRes.body.id).toBe(orderId);

    // Same key + different payload -> 409
    const conflictRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'idem-e2e-1')
      .send({ ...orderPayload, items: [{ sku: 'ITEM-1', quantity: 1 }] });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Unpaid acceptance rejected
    const unpaidAccept = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'ACCEPTED' });
    expect(unpaidAccept.status).toBe(409);

    // Signed payment webhook succeeds
    const webhookBody = {
      id: 'evt_e2e_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 35000 },
    };
    const signed = signWebhook(webhookBody);
    const payRes = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signed.header)
      .send(signed.raw);
    expect(payRes.status).toBe(200);

    // Replay rejected with 409
    const payReplay = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signed.header)
      .send(signed.raw);
    expect(payReplay.status).toBe(409);

    // Restaurant accepts & marks READY -> creates 1 PENDING dispatch job
    const acceptRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'ACCEPTED' });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.status).toBe('ACCEPTED');

    const readyRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'READY' });
    expect(readyRes.status).toBe(200);
    expect(readyRes.body.status).toBe('READY');

    const { rows: jobRows } = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM dispatch_jobs WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId],
    );
    expect(Number(jobRows[0]!.count)).toBe(1);
  });

  it('handles 50 parallel identical order requests with 1 Idempotency-Key atomically', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 0,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });
    const custToken = evalRes.body.customers[0].token as string;
    const restId = evalRes.body.restaurants[0].id as string;

    const payload = {
      restaurant_id: restId,
      items: [{ sku: 'ITEM-1', quantity: 1 }],
      delivery_location: { lat: 28.6139, lng: 77.209 },
    };

    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${custToken}`)
          .set('Idempotency-Key', 'race-50-key')
          .send(payload),
      ),
    );

    const createdIds = new Set(responses.map((r) => r.body.id));
    expect(createdIds.size).toBe(1);
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    const replays = responses.filter((r) => r.status === 200);
    expect(replays).toHaveLength(49);
    expect(replays.every((r) => r.headers['x-idempotent-replay'] === 'true')).toBe(true);

    const { rows: orderCount } = await pool.query<{ count: string }>(
      'SELECT count(*) AS count FROM orders',
    );
    expect(Number(orderCount[0]!.count)).toBe(1);

    const { rows: idemCount } = await pool.query<{ count: string }>(
      'SELECT count(*) AS count FROM idempotency_records',
    );
    expect(Number(idemCount[0]!.count)).toBe(1);
  });

  it('handles 25 parallel identical payment webhooks and 25 parallel READY transitions without 500s', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 0,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });
    const custToken = evalRes.body.customers[0].token as string;
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;

    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .set('Idempotency-Key', 'race-pay-order')
      .send({
        restaurant_id: restId,
        items: [{ sku: 'ITEM-2', quantity: 1 }],
        delivery_location: { lat: 28.6139, lng: 77.209 },
      });
    const orderId = orderRes.body.id as string;

    const webhookBody = {
      id: 'evt_race_25',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: 5000 },
    };
    const signed = signWebhook(webhookBody);

    const payResponses = await Promise.all(
      Array.from({ length: 25 }, () =>
        request(app)
          .post('/api/payments/webhook')
          .set('Content-Type', 'application/json')
          .set('X-Signature', signed.header)
          .send(signed.raw),
      ),
    );
    expect(payResponses.filter((r) => r.status === 200)).toHaveLength(1);
    expect(payResponses.filter((r) => r.status === 409)).toHaveLength(24);
    expect(payResponses.some((r) => r.status === 500)).toBe(false);

    await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${restToken}`)
      .send({ status: 'ACCEPTED' });

    const readyResponses = await Promise.all(
      Array.from({ length: 25 }, () =>
        request(app)
          .post(`/api/orders/${orderId}/status`)
          .set('Authorization', `Bearer ${restToken}`)
          .send({ status: 'READY' }),
      ),
    );
    expect(readyResponses.filter((r) => r.status === 200)).toHaveLength(1);
    expect(readyResponses.filter((r) => r.status === 409)).toHaveLength(24);

    const { rows: jobRows } = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM dispatch_jobs WHERE order_id = $1`,
      [orderId],
    );
    expect(Number(jobRows[0]!.count)).toBe(1);
  });
});
