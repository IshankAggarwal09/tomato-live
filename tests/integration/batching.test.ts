import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';
import { processSingleDispatchJob } from '../../src/modules/dispatch/dispatch.service.js';
import { acceptRiderOffer } from '../../src/modules/riders/offers.service.js';
import { getAcceptedRiderRoute } from '../../src/modules/batching/batching.service.js';
import type { BatchingConfig } from '../../src/modules/batching/batching.types.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';

const { pool } = createSafeTestPool();

const batchingConfig: BatchingConfig = {
  enabled: true,
  maxPickupDistanceMeters: 1500,
  maxExtraDistanceMeters: 1500,
  maxExtraEtaSeconds: 300,
  maxBatchSize: 2,
  etaConfig: {
    avgSpeedKmh: 20,
    roadFactor: 1.3,
    pickupHandlingSeconds: 120,
  },
};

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

async function createActorAndRider(opts: {
  lat: number;
  lng: number;
  capacity: number;
}): Promise<{ actorId: string; riderId: string }> {
  const actorRes = await pool.query<{ id: string }>(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('RIDER', $1, 'test-hash', true) RETURNING id`,
    [`rider-${crypto.randomUUID()}@test.local`],
  );
  const actorId = actorRes.rows[0]!.id;
  const riderRes = await pool.query<{ id: string }>(
    `INSERT INTO riders (actor_id, is_active) VALUES ($1, true) RETURNING id`,
    [actorId],
  );
  const riderId = riderRes.rows[0]!.id;

  for (let i = 1; i <= opts.capacity; i++) {
    await pool.query(`INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, $2)`, [
      riderId,
      i,
    ]);
  }

  await pool.query(
    `INSERT INTO rider_locations (rider_id, location, received_at)
     VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, statement_timestamp())`,
    [riderId, opts.lng, opts.lat],
  );

  return { actorId, riderId };
}

async function createRestaurant(lat: number, lng: number): Promise<string> {
  const actorRes = await pool.query<{ id: string }>(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('RESTAURANT', $1, 'test-hash', true) RETURNING id`,
    [`rest-${crypto.randomUUID()}@test.local`],
  );
  const restRes = await pool.query<{ id: string }>(
    `INSERT INTO restaurants (actor_id, name, location)
     VALUES ($1, 'Batch Rest', ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography)
     RETURNING id`,
    [actorRes.rows[0]!.id, lng, lat],
  );
  return restRes.rows[0]!.id;
}

async function createReadyOrderAndJob(opts: {
  restaurantId: string;
  deliveryLat: number;
  deliveryLng: number;
}): Promise<{ orderId: string; jobId: string; customerActorId: string }> {
  const custRes = await pool.query<{ id: string }>(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('CUSTOMER', $1, 'test-hash', true) RETURNING id`,
    [`cust-${crypto.randomUUID()}@test.local`],
  );
  const customerActorId = custRes.rows[0]!.id;

  const orderRes = await pool.query<{ id: string }>(
    `INSERT INTO orders (
       customer_id, restaurant_id, status, payment_status,
       delivery_location, total_minor
     )
     VALUES (
       $1, $2, 'READY', 'SUCCEEDED',
       ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, 25000
     )
     RETURNING id`,
    [customerActorId, opts.restaurantId, opts.deliveryLng, opts.deliveryLat],
  );
  const orderId = orderRes.rows[0]!.id;

  const jobRes = await pool.query<{ id: string }>(
    `INSERT INTO dispatch_jobs (order_id, status, run_at, round, generation)
     VALUES ($1, 'PENDING', statement_timestamp(), 1, 1)
     RETURNING id`,
    [orderId],
  );

  return { orderId, jobId: jobRes.rows[0]!.id, customerActorId };
}

describe('M4/Bonus 2A Batching Integration Tests', () => {
  it('TEST A: batches two compatible orders onto one capacity-2 rider', async () => {
    const { riderId } = await createActorAndRider({ lat: 12.9716, lng: 77.5946, capacity: 2 });
    const restId = await createRestaurant(12.972, 77.595);

    const o1 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.976,
      deliveryLng: 77.599,
    });
    const o2 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.977,
      deliveryLng: 77.6,
    });

    const d1 = await processSingleDispatchJob(pool, o1.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d1.outcome).toBe('OFFER_CREATED');
    if (d1.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    expect(d1.riderId).toBe(riderId);
    await acceptRiderOffer(pool, riderId, d1.offerId);

    const d2 = await processSingleDispatchJob(pool, o2.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d2.outcome).toBe('OFFER_CREATED');
    if (d2.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    expect(d2.riderId).toBe(riderId);
    await acceptRiderOffer(pool, riderId, d2.offerId);

    const route = await getAcceptedRiderRoute(
      pool,
      riderId,
      12.9716,
      77.5946,
      batchingConfig.etaConfig,
    );
    expect(route.length).toBe(4);
    expect(new Set(route.map((s) => s.orderId))).toEqual(new Set([o1.orderId, o2.orderId]));
  });

  it('TEST B: skips nearest incompatible rider and offers to next eligible rider', async () => {
    const near = await createActorAndRider({ lat: 12.9716, lng: 77.5946, capacity: 2 });
    const far = await createActorAndRider({ lat: 12.9725, lng: 77.5955, capacity: 2 });
    const restId = await createRestaurant(12.9718, 77.5948);

    // Near rider gets an order going North
    const o1 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.99,
      deliveryLng: 77.5948,
    });
    const d1 = await processSingleDispatchJob(pool, o1.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d1.outcome).toBe('OFFER_CREATED');
    if (d1.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    expect(d1.riderId).toBe(near.riderId);
    await acceptRiderOffer(pool, near.riderId, d1.offerId);

    // Second order goes South (incompatible detour > 1500m)
    const o2 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.95,
      deliveryLng: 77.5948,
    });
    const d2 = await processSingleDispatchJob(pool, o2.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d2.outcome).toBe('OFFER_CREATED');
    if (d2.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    expect(d2.riderId).toBe(far.riderId);
  });

  it('TEST E: capacity-1 rider never receives a second live reservation', async () => {
    const { riderId } = await createActorAndRider({ lat: 12.9716, lng: 77.5946, capacity: 1 });
    const restId = await createRestaurant(12.9718, 77.5948);

    const o1 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.975,
      deliveryLng: 77.598,
    });
    const o2 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.976,
      deliveryLng: 77.599,
    });

    const d1 = await processSingleDispatchJob(pool, o1.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d1.outcome).toBe('OFFER_CREATED');
    if (d1.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    expect(d1.riderId).toBe(riderId);

    const d2 = await processSingleDispatchJob(pool, o2.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d2.outcome).toBe('NO_RIDERS_AVAILABLE');
  });

  it('TEST G: prevents concurrent incompatible reservations on the same empty rider', async () => {
    const { riderId } = await createActorAndRider({ lat: 12.9716, lng: 77.5946, capacity: 2 });
    const restId = await createRestaurant(12.9718, 77.5948);

    const oNorth = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.99,
      deliveryLng: 77.5948,
    });
    const oSouth = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.95,
      deliveryLng: 77.5948,
    });

    const [r1, r2] = await Promise.all([
      processSingleDispatchJob(pool, oNorth.jobId, {
        radiusMeters: 5000,
        retryBackoffMs: 3000,
        batching: batchingConfig,
      }),
      processSingleDispatchJob(pool, oSouth.jobId, {
        radiusMeters: 5000,
        retryBackoffMs: 3000,
        batching: batchingConfig,
      }),
    ]);

    const outcomes = [r1.outcome, r2.outcome].sort();
    expect(outcomes).toEqual(['NO_RIDERS_AVAILABLE', 'OFFER_CREATED']);

    const liveOffers = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM rider_offers WHERE rider_id = $1 AND status IN ('PENDING', 'ACCEPTED')`,
      [riderId],
    );
    expect(Number(liveOffers.rows[0]!.count)).toBe(1);
  });

  it('TEST H & I: PENDING reservation participates in compatibility and companion expiration preserves first order', async () => {
    const { riderId } = await createActorAndRider({ lat: 12.9716, lng: 77.5946, capacity: 2 });
    const restId = await createRestaurant(12.9718, 77.5948);

    const o1 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.99,
      deliveryLng: 77.5948,
    });
    const o2Incompat = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.95,
      deliveryLng: 77.5948,
    });
    const o3Compat = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.991,
      deliveryLng: 77.595,
    });

    // o1 is PENDING (not yet accepted)
    const d1 = await processSingleDispatchJob(pool, o1.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d1.outcome).toBe('OFFER_CREATED');
    if (d1.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');

    // Incompatible o2 must be rejected even though o1 is only PENDING
    const d2 = await processSingleDispatchJob(pool, o2Incompat.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d2.outcome).toBe('NO_RIDERS_AVAILABLE');

    // Accept o1, then dispatch compatible o3
    await acceptRiderOffer(pool, riderId, d1.offerId);
    const d3 = await processSingleDispatchJob(pool, o3Compat.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    expect(d3.outcome).toBe('OFFER_CREATED');
    if (d3.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');

    // Expire o3's offer
    await pool.query(
      `UPDATE rider_offers SET status = 'EXPIRED', released_at = statement_timestamp() WHERE id = $1`,
      [d3.offerId],
    );

    const route = await getAcceptedRiderRoute(
      pool,
      riderId,
      12.9716,
      77.5946,
      batchingConfig.etaConfig,
    );
    expect(route.length).toBe(2);
    expect(route.every((s) => s.orderId === o1.orderId)).toBe(true);
  });

  it('TEST J: route progression removes delivered order and releases slot', async () => {
    const { riderId } = await createActorAndRider({ lat: 12.9716, lng: 77.5946, capacity: 2 });
    const restId = await createRestaurant(12.9718, 77.5948);

    const o1 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.975,
      deliveryLng: 77.598,
    });
    const o2 = await createReadyOrderAndJob({
      restaurantId: restId,
      deliveryLat: 12.976,
      deliveryLng: 77.599,
    });

    const d1 = await processSingleDispatchJob(pool, o1.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    if (d1.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    await acceptRiderOffer(pool, riderId, d1.offerId);

    const d2 = await processSingleDispatchJob(pool, o2.jobId, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    if (d2.outcome !== 'OFFER_CREATED') throw new Error('Expected OFFER_CREATED');
    await acceptRiderOffer(pool, riderId, d2.offerId);

    await pool.query(`UPDATE orders SET status = 'PICKED_UP' WHERE id IN ($1, $2)`, [
      o1.orderId,
      o2.orderId,
    ]);
    await pool.query(`UPDATE orders SET status = 'DELIVERED' WHERE id = $1`, [o1.orderId]);
    await pool.query(
      `UPDATE rider_offers SET status = 'COMPLETED', released_at = statement_timestamp() WHERE order_id = $1 AND status = 'ACCEPTED'`,
      [o1.orderId],
    );

    const routeAfterOne = await getAcceptedRiderRoute(
      pool,
      riderId,
      12.9716,
      77.5946,
      batchingConfig.etaConfig,
    );
    expect(routeAfterOne.length).toBe(1);
    expect(routeAfterOne[0]?.orderId).toBe(o2.orderId);
    expect(routeAfterOne[0]?.stopType).toBe('DELIVERY');
  });
});
