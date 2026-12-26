import { createHmac } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { processSingleDispatchJob } from '../../src/modules/dispatch/dispatch.service.js';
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
  BATCHING_ENABLED: 'true',
  RATE_LIMIT_ENABLED: 'false',
});

const app = createApp(env);

function signWebhook(body: Record<string, unknown>, ts = Math.floor(Date.now() / 1000)) {
  const payload = JSON.stringify(body);
  const sig = createHmac('sha256', webhookSecret).update(`${ts}.${payload}`).digest('hex');
  return { payload, header: `t=${ts},v1=${sig}` };
}

beforeAll(async () => {
  await runMigrations(pool);
});

beforeEach(async () => {
  await cleanupTestDatabase(pool);
});

afterAll(async () => {
  await cleanupTestDatabase(pool);
  await closePool(pool);
});

describe('Bonus 2B Rider Route API & Route-Aware ETA Integration Tests', () => {
  it('enforces auth, RBAC, ownership, UUID validation, and returns empty/batched/progressed routes', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        customers: 2,
        restaurants: 1,
        riders: 2,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      });
    expect(evalRes.status).toBe(200);
    const { customers, restaurants, riders } = evalRes.body;
    const riderA = riders[0];
    const riderB = riders[1];
    const rest = restaurants[0];
    const cust1 = customers[0];
    const cust2 = customers[1];

    expect(riderA.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(riderB.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(rest.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(cust1.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(cust2.id).toMatch(/^[0-9a-f-]{36}$/i);

    // Unauthenticated -> 401
    const unauth = await request(app).get(`/api/riders/${riderA.id}/route`);
    expect(unauth.status).toBe(401);

    // Customer -> 403
    const custForbidden = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${cust1.token}`);
    expect(custForbidden.status).toBe(403);

    // Restaurant -> 403
    const restForbidden = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${rest.token}`);
    expect(restForbidden.status).toBe(403);

    // Another rider -> 403
    const otherRider = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderB.token}`);
    expect(otherRider.status).toBe(403);

    // Invalid UUID -> 403 (ownership middleware rejects non-matching param)
    const badUuid = await request(app)
      .get('/api/riders/not-a-uuid/route')
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(badUuid.status).toBe(403);

    // Empty route
    const emptyRoute = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(emptyRoute.status).toBe(200);
    expect(emptyRoute.body).toEqual({
      rider_id: riderA.id,
      batched: false,
      active_orders: 0,
      total_distance_meters: 0,
      total_eta_seconds: 0,
      stops: [],
    });

    // Bring riderA online near restaurant, keep riderB offline/outside radius
    await request(app)
      .post(`/api/riders/${riderA.id}/location`)
      .set('Authorization', `Bearer ${riderA.token}`)
      .send({ lat: 12.9716, lng: 77.5946 });

    const menuRes = await request(app)
      .get(`/api/restaurants/${rest.id}/menu`)
      .set('Authorization', `Bearer ${cust1.token}`);
    const itemId = menuRes.body.items[0].id;

    // Create & pay two compatible orders
    const orderIds: string[] = [];
    for (const [idx, cust] of [cust1, cust2].entries()) {
      const oRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${cust.token}`)
        .set('Idempotency-Key', `batch-api-${idx}-${Date.now()}`)
        .send({
          restaurant_id: rest.id,
          items: [{ menu_item_id: itemId, quantity: 1 }],
          delivery_location: { lat: 12.975 + idx * 0.001, lng: 77.598 + idx * 0.001 },
        });
      expect(oRes.status).toBe(201);
      const orderId = oRes.body.id;
      orderIds.push(orderId);

      const whBody = {
        id: `evt-${idx}-${Date.now()}`,
        type: 'payment.succeeded',
        data: {
          order_id: orderId,
          amount: oRes.body.total,
        },
      };
      const wh = signWebhook(whBody);
      await request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', wh.header)
        .send(wh.payload)
        .expect(200);

      await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${rest.token}`)
        .send({ status: 'ACCEPTED' })
        .expect(200);

      await request(app)
        .post(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${rest.token}`)
        .send({ status: 'READY' })
        .expect(200);
    }

    // Dispatch both orders to riderA
    const jobsRes = await pool.query<{ id: string }>(
      `SELECT id FROM dispatch_jobs WHERE order_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
      [orderIds],
    );
    for (const job of jobsRes.rows) {
      const outcome = await processSingleDispatchJob(pool, job.id, {
        radiusMeters: 5000,
        retryBackoffMs: 3000,
        batching: {
          enabled: true,
          maxPickupDistanceMeters: 1500,
          maxExtraDistanceMeters: 1500,
          maxExtraEtaSeconds: 300,
          maxBatchSize: 2,
          etaConfig: {
            avgSpeedKmh: env.ETA_AVG_SPEED_KMH,
            roadFactor: env.ETA_ROAD_FACTOR,
            pickupHandlingSeconds: env.ETA_PICKUP_HANDLING_SECONDS,
          },
        },
      });
      expect(outcome.outcome).toBe('OFFER_CREATED');
    }

    // Pending offers must NOT appear in GET /api/riders/:id/route
    const pendingRoute = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(pendingRoute.body.active_orders).toBe(0);

    // Accept both offers
    const offersRes = await request(app)
      .get(`/api/riders/${riderA.id}/offers`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(offersRes.body.offers.length).toBe(2);
    for (const offer of offersRes.body.offers) {
      await request(app)
        .post(`/api/riders/${riderA.id}/offers/${offer.offer_id}/accept`)
        .set('Authorization', `Bearer ${riderA.token}`)
        .expect(200);
    }

    // Batched route has 4 stops
    const batchedRoute = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(batchedRoute.status).toBe(200);
    expect(batchedRoute.body.batched).toBe(true);
    expect(batchedRoute.body.active_orders).toBe(2);
    expect(batchedRoute.body.stops.length).toBe(4);
    expect(batchedRoute.body.total_distance_meters).toBeGreaterThan(0);
    expect(batchedRoute.body.total_eta_seconds).toBeGreaterThan(0);

    // Customer privacy: cust1 cannot access cust2's order
    const crossOrder = await request(app)
      .get(`/api/orders/${orderIds[1]}`)
      .set('Authorization', `Bearer ${cust1.token}`);
    expect(crossOrder.status).toBe(403);

    // Pick up order 1 -> 3 stops remaining
    await request(app)
      .post(`/api/orders/${orderIds[0]}/status`)
      .set('Authorization', `Bearer ${riderA.token}`)
      .send({ status: 'PICKED_UP' })
      .expect(200);

    const threeStops = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(threeStops.body.stops.length).toBe(3);

    // Pick up order 2 -> 2 delivery stops remaining
    await request(app)
      .post(`/api/orders/${orderIds[1]}/status`)
      .set('Authorization', `Bearer ${riderA.token}`)
      .send({ status: 'PICKED_UP' })
      .expect(200);

    const twoStops = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(twoStops.body.stops.length).toBe(2);
    expect(twoStops.body.stops.every((s: { type: string }) => s.type === 'DELIVERY')).toBe(true);

    // Deliver order 1 -> 1 stop remaining
    await request(app)
      .post(`/api/orders/${orderIds[0]}/status`)
      .set('Authorization', `Bearer ${riderA.token}`)
      .send({ status: 'DELIVERED' })
      .expect(200);

    const oneStop = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(oneStop.body.batched).toBe(false);
    expect(oneStop.body.active_orders).toBe(1);
    expect(oneStop.body.stops.length).toBe(1);
    expect(oneStop.body.stops[0].order_id).toBe(orderIds[1]);

    // Deliver order 2 -> empty route
    await request(app)
      .post(`/api/orders/${orderIds[1]}/status`)
      .set('Authorization', `Bearer ${riderA.token}`)
      .send({ status: 'DELIVERED' })
      .expect(200);

    const finalRoute = await request(app)
      .get(`/api/riders/${riderA.id}/route`)
      .set('Authorization', `Bearer ${riderA.token}`);
    expect(finalRoute.body.active_orders).toBe(0);
    expect(finalRoute.body.stops).toEqual([]);
  });
});
