import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import type { BatchingConfig } from '../../src/modules/batching/batching.types.js';
import { processSingleDispatchJob } from '../../src/modules/dispatch/dispatch.service.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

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

describe('Dispatch Keyset Pagination & Post-Lock Validation Integration Tests', () => {
  it('considers >500 incompatible candidates and assigns the 501st eligible rider', async () => {
    const restActor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('RESTAURANT', 'pag-rest@test.local', 'h', true) RETURNING id`,
    );
    const restRes = await pool.query<{ id: string }>(
      `INSERT INTO restaurants (actor_id, name, location)
       VALUES ($1, 'Pag Rest', ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography) RETURNING id`,
      [restActor.rows[0]!.id],
    );
    const restId = restRes.rows[0]!.id;

    const custActor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('CUSTOMER', 'pag-cust@test.local', 'h', true) RETURNING id`,
    );
    const custId = custActor.rows[0]!.id;

    // Create 500 incompatible riders (closer) each holding an ACCEPTED order going far North (13.02)
    for (let i = 0; i < 500; i++) {
      const rActor = await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash, is_active)
         VALUES ('RIDER', $1, 'h', true) RETURNING id`,
        [`pag-r-${i}@test.local`],
      );
      const rRes = await pool.query<{ id: string }>(
        `INSERT INTO riders (actor_id, is_active) VALUES ($1, true) RETURNING id`,
        [rActor.rows[0]!.id],
      );
      const riderId = rRes.rows[0]!.id;
      const s1 = await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1) RETURNING id`,
        [riderId],
      );
      await pool.query(`INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 2)`, [
        riderId,
      ]);
      await pool.query(
        `INSERT INTO rider_locations (rider_id, location, received_at)
         VALUES ($1, ST_SetSRID(ST_MakePoint(77.5946, 12.9716 + $2 * 0.00001), 4326)::geography, statement_timestamp())`,
        [riderId, i],
      );
      const existingOrd = await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, status, payment_status, delivery_location, total_minor)
         VALUES ($1, $2, 'READY', 'SUCCEEDED', ST_SetSRID(ST_MakePoint(77.5946, 13.02), 4326)::geography, 10000) RETURNING id`,
        [custId, restId],
      );
      await pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, round, created_at, expires_at, accepted_at)
         VALUES ($1, $2, $3, 'ACCEPTED', 1, statement_timestamp(), statement_timestamp() + interval '30 seconds', statement_timestamp())`,
        [existingOrd.rows[0]!.id, riderId, s1.rows[0]!.id],
      );
    }

    // 501st rider: slightly farther (12.98), empty, compatible
    const r501Actor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('RIDER', 'pag-r-501@test.local', 'h', true) RETURNING id`,
    );
    const r501Res = await pool.query<{ id: string }>(
      `INSERT INTO riders (actor_id, is_active) VALUES ($1, true) RETURNING id`,
      [r501Actor.rows[0]!.id],
    );
    const rider501Id = r501Res.rows[0]!.id;
    await pool.query(
      `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1), ($1, 2)`,
      [rider501Id],
    );
    await pool.query(
      `INSERT INTO rider_locations (rider_id, location, received_at)
       VALUES ($1, ST_SetSRID(ST_MakePoint(77.5946, 12.98), 4326)::geography, statement_timestamp())`,
      [rider501Id],
    );

    // Target order going South (12.95) - incompatible with all 500 North-bound riders
    const targetOrd = await pool.query<{ id: string }>(
      `INSERT INTO orders (customer_id, restaurant_id, status, payment_status, delivery_location, total_minor)
       VALUES ($1, $2, 'READY', 'SUCCEEDED', ST_SetSRID(ST_MakePoint(77.5946, 12.95), 4326)::geography, 25000) RETURNING id`,
      [custId, restId],
    );
    const targetJob = await pool.query<{ id: string }>(
      `INSERT INTO dispatch_jobs (order_id, status, run_at, round, generation)
       VALUES ($1, 'PENDING', statement_timestamp(), 1, 1) RETURNING id`,
      [targetOrd.rows[0]!.id],
    );

    const t0 = performance.now();
    const outcome = await processSingleDispatchJob(pool, targetJob.rows[0]!.id, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      batching: batchingConfig,
    });
    const durationMs = Math.round(performance.now() - t0);

    expect(outcome.outcome).toBe('OFFER_CREATED');
    if (outcome.outcome === 'OFFER_CREATED') {
      expect(outcome.riderId).toBe(rider501Id);
    }
    expect(durationMs).toBeLessThan(15000);
  }, 30000);

  it('validates post-lock eligibility when BATCHING_ENABLED=false and under concurrency', async () => {
    const restActor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('RESTAURANT', 'postlock-rest@test.local', 'h', true) RETURNING id`,
    );
    const restRes = await pool.query<{ id: string }>(
      `INSERT INTO restaurants (actor_id, name, location)
       VALUES ($1, 'PostLock Rest', ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography) RETURNING id`,
      [restActor.rows[0]!.id],
    );
    const restId = restRes.rows[0]!.id;

    const rActor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('RIDER', 'postlock-r@test.local', 'h', true) RETURNING id`,
    );
    const rRes = await pool.query<{ id: string }>(
      `INSERT INTO riders (actor_id, is_active) VALUES ($1, true) RETURNING id`,
      [rActor.rows[0]!.id],
    );
    const riderId = rRes.rows[0]!.id;
    await pool.query(`INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1)`, [
      riderId,
    ]);
    await pool.query(
      `INSERT INTO rider_locations (rider_id, location, received_at)
       VALUES ($1, ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography, statement_timestamp())`,
      [riderId],
    );

    const custActor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('CUSTOMER', 'postlock-c@test.local', 'h', true) RETURNING id`,
    );
    const jobIds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const ord = await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, status, payment_status, delivery_location, total_minor)
         VALUES ($1, $2, 'READY', 'SUCCEEDED', ST_SetSRID(ST_MakePoint(77.595, 12.975), 4326)::geography, 10000) RETURNING id`,
        [custActor.rows[0]!.id, restId],
      );
      const job = await pool.query<{ id: string }>(
        `INSERT INTO dispatch_jobs (order_id, status, run_at, round, generation)
         VALUES ($1, 'PENDING', statement_timestamp(), 1, 1) RETURNING id`,
        [ord.rows[0]!.id],
      );
      jobIds.push(job.rows[0]!.id);
    }

    const [r1, r2] = await Promise.all([
      processSingleDispatchJob(pool, jobIds[0]!, {
        radiusMeters: 5000,
        retryBackoffMs: 3000,
        batching: { ...batchingConfig, enabled: false },
      }),
      processSingleDispatchJob(pool, jobIds[1]!, {
        radiusMeters: 5000,
        retryBackoffMs: 3000,
        batching: { ...batchingConfig, enabled: false },
      }),
    ]);

    expect([r1.outcome, r2.outcome].sort()).toEqual(['NO_RIDERS_AVAILABLE', 'OFFER_CREATED']);
  });
});
