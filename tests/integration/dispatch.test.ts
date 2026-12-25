import { createHmac } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import {
  processDueDispatchJobs,
  processSingleDispatchJob,
} from '../../src/modules/dispatch/dispatch.service.js';
import { handleDispatchQueueMessage } from '../../src/modules/dispatch/dispatch.consumer.js';
import type { DispatchQueuePublisher } from '../../src/modules/dispatch/dispatch.queue.js';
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
});

const app = createApp(env);

function signWebhook(body: Record<string, unknown>, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const v1 = createHmac('sha256', webhookSecret).update(`${ts}.${raw}`).digest('hex');
  return { raw, header: `t=${ts},v1=${v1}` };
}

async function createPaidReadyOrder(
  custToken: string,
  restId: string,
  restToken: string,
  key: string,
): Promise<string> {
  const createRes = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${custToken}`)
    .set('Idempotency-Key', key)
    .send({
      restaurant_id: restId,
      items: [{ sku: 'ITEM-1', quantity: 1 }],
      delivery_location: { lat: 28.6139, lng: 77.209 },
    });
  const orderId = createRes.body.id as string;

  const signed = signWebhook({
    id: `evt_${key}`,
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

  return orderId;
}

describe('M4 Asynchronous Dispatch & Rider Offers Integration Tests', () => {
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

  it('TEST A, D, F, J, K, M, Q, R: complete async dispatch, concurrent accept, pickup, delivery, and slot reuse', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });

    const [r1, r2] = evalRes.body.riders as Array<{ id: string; token: string }>;
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    // Empty offers initially (TEST K)
    const emptyOffers = await request(app)
      .get(`/api/riders/${r1!.id}/offers`)
      .set('Authorization', `Bearer ${r1!.token}`);
    expect(emptyOffers.status).toBe(200);
    expect(emptyOffers.body).toEqual({ offers: [] });

    // Place r1 at restaurant, r2 further away
    await request(app)
      .post(`/api/riders/${r1!.id}/location`)
      .set('Authorization', `Bearer ${r1!.token}`)
      .send({ lat: 28.6139, lng: 77.209 });
    await request(app)
      .post(`/api/riders/${r2!.id}/location`)
      .set('Authorization', `Bearer ${r2!.token}`)
      .send({ lat: 28.625, lng: 77.22 });

    // Order becomes READY -> job enqueued, no offer yet (TEST R)
    const orderId = await createPaidReadyOrder(custToken, restId, restToken, 'm4-e2e-1');
    const preWorkerOffers = await request(app)
      .get(`/api/riders/${r1!.id}/offers`)
      .set('Authorization', `Bearer ${r1!.token}`);
    expect(preWorkerOffers.body.offers).toHaveLength(0);

    // 20 competing dispatch attempts for 1 READY order -> exactly 1 live offer (TEST D)
    const { rows: jobRows } = await pool.query<{ id: string }>(
      `SELECT id FROM dispatch_jobs WHERE order_id = $1`,
      [orderId],
    );
    const jobId = jobRows[0]!.id;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        processSingleDispatchJob(pool, jobId, { radiusMeters: 5000, retryBackoffMs: 3000 }),
      ),
    );

    const { rows: offerRows } = await pool.query<{ id: string; rider_id: string }>(
      `SELECT id, rider_id FROM rider_offers WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId],
    );
    expect(offerRows).toHaveLength(1);
    expect(offerRows[0]!.rider_id).toBe(r1!.id);
    const offerId = offerRows[0]!.id;

    // r2 cannot accept r1's offer (TEST J)
    const unauthAccept = await request(app)
      .post(`/api/riders/${r2!.id}/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${r2!.token}`);
    expect(unauthAccept.status).toBe(404);

    // 25 concurrent acceptance requests by r1 -> 1 physical assignment + 1 RIDER_ASSIGNED event (TEST F)
    const acceptResponses = await Promise.all(
      Array.from({ length: 25 }, () =>
        request(app)
          .post(`/api/riders/${r1!.id}/offers/${offerId}/accept`)
          .set('Authorization', `Bearer ${r1!.token}`),
      ),
    );
    expect(acceptResponses.every((r) => r.status === 200)).toBe(true);

    const { rows: eventRows } = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM order_events WHERE order_id = $1 AND event_type = 'RIDER_ASSIGNED'`,
      [orderId],
    );
    expect(Number(eventRows[0]!.count)).toBe(1);

    // Pickup & Deliver -> completes offer and frees slot (TEST M, Q)
    const pickupRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${r1!.token}`)
      .send({ status: 'PICKED_UP' });
    expect(pickupRes.status).toBe(200);

    const deliverRes = await request(app)
      .post(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${r1!.token}`)
      .send({ status: 'DELIVERED' });
    expect(deliverRes.status).toBe(200);

    // Slot is now free for order 2
    const order2Id = await createPaidReadyOrder(custToken, restId, restToken, 'm4-e2e-2');
    await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 10 });
    const { rows: o2Offers } = await pool.query<{ rider_id: string }>(
      `SELECT rider_id FROM rider_offers WHERE order_id = $1 AND status = 'PENDING'`,
      [order2Id],
    );
    expect(o2Offers[0]?.rider_id).toBe(r1!.id);
  });

  it('TEST E: 50 READY orders targeting 1 rider with capacity=2 never exceed 2 live reservations', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });

    const rider = evalRes.body.riders[0];
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    const orderIds = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        createPaidReadyOrder(custToken, restId, restToken, `cap50-${i}`),
      ),
    );
    expect(orderIds).toHaveLength(50);

    const { rows: jobs } = await pool.query<{ id: string }>(
      `SELECT id FROM dispatch_jobs WHERE status = 'PENDING'`,
    );
    await Promise.all(
      jobs.map((j) =>
        processSingleDispatchJob(pool, j.id, { radiusMeters: 5000, retryBackoffMs: 3000 }),
      ),
    );

    const { rows: liveOffers } = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM rider_offers WHERE rider_id = $1 AND status IN ('PENDING', 'ACCEPTED')`,
      [rider.id],
    );
    expect(Number(liveOffers[0]!.count)).toBe(2);
  });

  it('TEST G & H: expires offer at boundary, rejects late acceptance with 409 OFFER_EXPIRED, and dispatches to next rider', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });

    const [r1, r2] = evalRes.body.riders as Array<{ id: string; token: string }>;
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    await request(app)
      .post(`/api/riders/${r1!.id}/location`)
      .set('Authorization', `Bearer ${r1!.token}`)
      .send({ lat: 28.6139, lng: 77.209 });
    await request(app)
      .post(`/api/riders/${r2!.id}/location`)
      .set('Authorization', `Bearer ${r2!.token}`)
      .send({ lat: 28.62, lng: 77.215 });

    const orderId = await createPaidReadyOrder(custToken, restId, restToken, 'm4-exp-1');
    await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 10 });

    const { rows: offers1 } = await pool.query<{ id: string }>(
      `SELECT id FROM rider_offers WHERE order_id = $1 AND rider_id = $2`,
      [orderId, r1!.id],
    );
    const offer1Id = offers1[0]!.id;

    // Force offer1 to be expired
    await pool.query(
      `UPDATE rider_offers SET created_at = now() - interval '31 seconds', expires_at = now() - interval '1 second' WHERE id = $1`,
      [offer1Id],
    );

    // Late acceptance -> 409 OFFER_EXPIRED and persists EXPIRED status
    const lateRes = await request(app)
      .post(`/api/riders/${r1!.id}/offers/${offer1Id}/accept`)
      .set('Authorization', `Bearer ${r1!.token}`);
    expect(lateRes.status).toBe(409);
    expect(lateRes.body.error.code).toBe('OFFER_EXPIRED');

    // Make dispatch job due now -> worker offers to r2
    await pool.query(`UPDATE dispatch_jobs SET run_at = now() WHERE order_id = $1`, [orderId]);
    await processDueDispatchJobs(pool, { radiusMeters: 5000, retryBackoffMs: 3000, batchSize: 10 });

    const { rows: offers2 } = await pool.query<{ rider_id: string }>(
      `SELECT rider_id FROM rider_offers WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId],
    );
    expect(offers2[0]?.rider_id).toBe(r2!.id);
  });

  it('handles duplicate delivery, obsolete generation, early delivery, and no-rider progressive backoff', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });

    const rider = evalRes.body.riders[0];
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    // Make rider offline so no riders are available initially
    await pool.query(
      `UPDATE rider_locations SET received_at = now() - interval '120 seconds' WHERE rider_id = $1`,
      [rider.id],
    );

    const orderId = await createPaidReadyOrder(custToken, restId, restToken, 'm4-queue-edge');
    const { rows: jobRows } = await pool.query<{ id: string }>(
      `SELECT id FROM dispatch_jobs WHERE order_id = $1`,
      [orderId],
    );
    const jobId = jobRows[0]!.id;

    // 1. No riders available -> progressive backoff + generation 2
    const noRiderOutcome = await processSingleDispatchJob(
      pool,
      jobId,
      { radiusMeters: 5000, retryBackoffMs: 2000 },
      1,
    );
    expect(noRiderOutcome.outcome).toBe('NO_RIDERS_AVAILABLE');
    if (noRiderOutcome.outcome === 'NO_RIDERS_AVAILABLE') {
      expect(noRiderOutcome.nextGeneration).toBe(2);
      expect(noRiderOutcome.delaySeconds).toBeGreaterThanOrEqual(2);
    }

    // 2. Obsolete generation (1) is ignored
    const obsoleteOutcome = await processSingleDispatchJob(
      pool,
      jobId,
      { radiusMeters: 5000, retryBackoffMs: 2000 },
      1,
    );
    expect(obsoleteOutcome.outcome).toBe('OBSOLETE_GENERATION');

    // 3. Early delivery (generation 2 before run_at) returns FUTURE_JOB
    const earlyOutcome = await processSingleDispatchJob(
      pool,
      jobId,
      { radiusMeters: 5000, retryBackoffMs: 2000 },
      2,
    );
    expect(earlyOutcome.outcome).toBe('FUTURE_JOB');

    // 4. Rider comes online and job becomes due -> OFFER_CREATED
    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ lat: 28.6139, lng: 77.209 });
    await pool.query(`UPDATE dispatch_jobs SET run_at = now() WHERE id = $1`, [jobId]);

    const offerOutcome = await processSingleDispatchJob(
      pool,
      jobId,
      { radiusMeters: 5000, retryBackoffMs: 2000 },
      2,
    );
    expect(offerOutcome.outcome).toBe('OFFER_CREATED');
  });

  it('recovers lost next-generation notification when generation 1 is redelivered', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });

    const rider = evalRes.body.riders[0];
    const restId = evalRes.body.restaurants[0].id as string;
    const restToken = evalRes.body.restaurants[0].token as string;
    const custToken = evalRes.body.customers[0].token as string;

    await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ lat: 28.6139, lng: 77.209 });

    const orderId = await createPaidReadyOrder(custToken, restId, restToken, 'm4-recover-gen');
    const { rows: jobRows } = await pool.query<{ id: string }>(
      `SELECT id FROM dispatch_jobs WHERE order_id = $1`,
      [orderId],
    );
    const jobId = jobRows[0]!.id;

    // Simulate generation 1 succeeding in DB, but failing to publish generation 2
    const failingPublisher: DispatchQueuePublisher = {
      async publish() {
        throw new Error('simulated queue outage');
      },
    };
    await expect(
      handleDispatchQueueMessage({ job_id: jobId, generation: 1 }, failingPublisher),
    ).rejects.toThrow(/Failed to publish next dispatch generation/);

    // Now Vercel redelivers generation 1 while publisher is healthy -> recovers generation 2
    const published: Array<{ job_id: string; generation: number }> = [];
    const healthyPublisher: DispatchQueuePublisher = {
      async publish(msg) {
        published.push(msg);
      },
    };
    await handleDispatchQueueMessage({ job_id: jobId, generation: 1 }, healthyPublisher);
    expect(published).toEqual([{ job_id: jobId, generation: 2 }]);
  });
});
