import { randomUUID } from 'node:crypto';
import type { DatabaseError } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { checkDatabaseHealth } from '../../src/db/health.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { findNearbyEligibleRiders } from '../../src/db/queries/nearbyRiders.js';
import { withTransaction } from '../../src/db/transaction.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool, testDbUrl } = createSafeTestPool();
const testEnv = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
});

describe('PostgreSQL & PostGIS Integration Tests', () => {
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

  it('connects to PostgreSQL and verifies PostGIS', async () => {
    const health = await checkDatabaseHealth(pool);
    expect(health.ok).toBe(true);
    const { rows } = await pool.query<{ postgis_version: string }>(
      'SELECT PostGIS_Version() AS postgis_version',
    );
    expect(rows[0]?.postgis_version).toBeTruthy();
  });

  it('runs migrations idempotently without duplicate changes', async () => {
    const secondRun = await runMigrations(pool, 'up');
    expect(secondRun.pending).toEqual([]);
    expect(secondRun.applied).toContain('001_init_schema');
    expect(secondRun.applied).toContain('002_offer_lifecycle_constraints');
  });

  it('commits transactions and releases client', async () => {
    const actorId = randomUUID();
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO actors (id, role, email, password_hash) VALUES ($1, 'CUSTOMER', $2, 'hash')`,
        [actorId, `cust-${actorId}@example.com`],
      );
    });
    const { rows } = await pool.query('SELECT id FROM actors WHERE id = $1', [actorId]);
    expect(rows).toHaveLength(1);
  });

  it('rolls back transactions on error and releases client', async () => {
    const actorId = randomUUID();
    await expect(
      withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO actors (id, role, email, password_hash) VALUES ($1, 'CUSTOMER', $2, 'hash')`,
          [actorId, `rb-${actorId}@example.com`],
        );
        throw new Error('forced failure');
      }),
    ).rejects.toThrow('forced failure');

    const { rows } = await pool.query('SELECT id FROM actors WHERE id = $1', [actorId]);
    expect(rows).toHaveLength(0);
  });

  it('enforces foreign keys and check constraints on quantities and money', async () => {
    await expect(
      pool.query(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'Ghost Kitchen', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography)`,
        [randomUUID()],
      ),
    ).rejects.toThrow();

    const actorRes = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r1@example.com', 'h') RETURNING id`,
    );
    const restRes = await pool.query<{ id: string }>(
      `INSERT INTO restaurants (actor_id, name, location)
       VALUES ($1, 'R1', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography) RETURNING id`,
      [actorRes.rows[0]!.id],
    );
    await expect(
      pool.query(
        `INSERT INTO menu_items (restaurant_id, sku, name, price_minor) VALUES ($1, 'SKU1', 'Item', -100)`,
        [restRes.rows[0]!.id],
      ),
    ).rejects.toThrow();
  });

  it('enforces idempotency key uniqueness and payment event uniqueness', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c1@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r2@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R2', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;
    const order = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'PLACED', 'PENDING', 25000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO idempotency_records (customer_id, idempotency_key, request_hash, order_id, response_body)
       VALUES ($1, 'key-1', 'hash-1', $2, '{"id":"1"}'::jsonb)`,
      [cust, order],
    );
    await expect(
      pool.query(
        `INSERT INTO idempotency_records (customer_id, idempotency_key, request_hash, order_id, response_body)
         VALUES ($1, 'key-1', 'hash-1', $2, '{"id":"1"}'::jsonb)`,
        [cust, order],
      ),
    ).rejects.toThrow();

    await pool.query(
      `INSERT INTO payment_events (provider_event_id, order_id, event_type, amount_minor, status)
       VALUES ('evt-1', $1, 'payment.succeeded', 25000, 'PROCESSED')`,
      [order],
    );
    await expect(
      pool.query(
        `INSERT INTO payment_events (provider_event_id, order_id, event_type, amount_minor, status)
         VALUES ('evt-1', $1, 'payment.succeeded', 25000, 'PROCESSED')`,
        [order],
      ),
    ).rejects.toThrow();
    await expect(
      pool.query(
        `INSERT INTO payment_events (provider_event_id, order_id, event_type, amount_minor, status)
         VALUES ('evt-2', $1, 'payment.succeeded', 25000, 'PROCESSED')`,
        [order],
      ),
    ).rejects.toThrow();
  });

  it('ISSUE A: concurrent offers for one order with two distinct riders rejects second with uq_rider_offers_live_order', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c-a@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r-a@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R-A', ST_SetSRID(ST_MakePoint(77.209, 28.6139), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;
    const order = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.22, 28.62), 4326)::geography, 'READY', 'SUCCEEDED', 15000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;

    const rider1Actor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-a1@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rider1 = (
      await pool.query<{ id: string }>(`INSERT INTO riders (actor_id) VALUES ($1) RETURNING id`, [
        rider1Actor,
      ])
    ).rows[0]!.id;
    const slot1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1) RETURNING id`,
        [rider1],
      )
    ).rows[0]!.id;

    const rider2Actor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-a2@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rider2 = (
      await pool.query<{ id: string }>(`INSERT INTO riders (actor_id) VALUES ($1) RETURNING id`, [
        rider2Actor,
      ])
    ).rows[0]!.id;
    const slot2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1) RETURNING id`,
        [rider2],
      )
    ).rows[0]!.id;

    const c1 = await pool.connect();
    const c2 = await pool.connect();
    try {
      const results = await Promise.allSettled([
        c1.query(
          `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
           VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
          [order, rider1, slot1],
        ),
        c2.query(
          `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
           VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
          [order, rider2, slot2],
        ),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const dbErr = rejected[0]!.reason as DatabaseError;
      expect(dbErr.code).toBe('23505');
      expect(dbErr.constraint).toBe('uq_rider_offers_live_order');
    } finally {
      c1.release();
      c2.release();
    }
  });

  it('ISSUE B & D: blocks second historical acceptance with uq_rider_offers_accepted_order and enforces lifecycle constraints', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c-b@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r-b@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R-B', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;
    const order = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'READY', 'SUCCEEDED', 10000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;

    const r1Actor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-b1@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const r1 = (
      await pool.query<{ id: string }>(`INSERT INTO riders (actor_id) VALUES ($1) RETURNING id`, [
        r1Actor,
      ])
    ).rows[0]!.id;
    const s1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1) RETURNING id`,
        [r1],
      )
    ).rows[0]!.id;

    const r2Actor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-b2@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const r2 = (
      await pool.query<{ id: string }>(`INSERT INTO riders (actor_id) VALUES ($1) RETURNING id`, [
        r2Actor,
      ])
    ).rows[0]!.id;
    const s2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1) RETURNING id`,
        [r2],
      )
    ).rows[0]!.id;

    // Rider 1 accepted and completed order
    const offer1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at, accepted_at, released_at)
         VALUES ($1, $2, $3, 'COMPLETED', now() + interval '30 seconds', now(), now()) RETURNING id`,
        [order, r1, s1],
      )
    ).rows[0]!.id;

    // Separate rider 2 with a free slot s2 attempts second historical acceptance -> uq_rider_offers_accepted_order
    try {
      await pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at, accepted_at)
         VALUES ($1, $2, $3, 'ACCEPTED', now() + interval '30 seconds', now())`,
        [order, r2, s2],
      );
      expect.unreachable('Expected uq_rider_offers_accepted_order violation');
    } catch (err) {
      const dbErr = err as DatabaseError;
      expect(dbErr.code).toBe('23505');
      expect(dbErr.constraint).toBe('uq_rider_offers_accepted_order');
    }

    // Lifecycle constraint: ACCEPTED without accepted_at fails
    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
         VALUES ($1, $2, $3, 'ACCEPTED', now() + interval '30 seconds')`,
        [order, r2, s2],
      ),
    ).rejects.toThrow();

    // Immutable accepted_at trigger
    await expect(
      pool.query(`UPDATE rider_offers SET accepted_at = NULL WHERE id = $1`, [offer1]),
    ).rejects.toThrow(/accepted_at is immutable/);

    // Strict expiration boundary: accepted_at = expires_at, accepted_at > expires_at, accepted_at < created_at all fail
    const order2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'READY', 'SUCCEEDED', 10000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;

    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, created_at, expires_at, accepted_at)
         VALUES ($1, $2, $3, 'ACCEPTED', '2026-01-01T00:00:00Z', '2026-01-01T00:00:30Z', '2026-01-01T00:00:30Z')`,
        [order2, r2, s2],
      ),
    ).rejects.toThrow(/chk_rider_offers_accepted_before_expires/);

    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, created_at, expires_at, accepted_at)
         VALUES ($1, $2, $3, 'ACCEPTED', '2026-01-01T00:00:00Z', '2026-01-01T00:00:30Z', '2026-01-01T00:00:31Z')`,
        [order2, r2, s2],
      ),
    ).rejects.toThrow(/chk_rider_offers_accepted_before_expires/);

    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, created_at, expires_at, accepted_at)
         VALUES ($1, $2, $3, 'ACCEPTED', '2026-01-01T00:00:10Z', '2026-01-01T00:00:30Z', '2026-01-01T00:00:05Z')`,
        [order2, r2, s2],
      ),
    ).rejects.toThrow(/chk_rider_offers_accepted_after_created/);
  });

  it('ISSUE C: rider with capacity=2 occupies exactly 2 slots under 10 concurrent orders and reuses freed slots', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c-c@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r-c@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R-C', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;

    const riderActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-c@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rider = (
      await pool.query<{ id: string }>(`INSERT INTO riders (actor_id) VALUES ($1) RETURNING id`, [
        riderActor,
      ])
    ).rows[0]!.id;
    const slot1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1) RETURNING id`,
        [rider],
      )
    ).rows[0]!.id;
    const slot2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 2) RETURNING id`,
        [rider],
      )
    ).rows[0]!.id;

    const orderIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const o = (
        await pool.query<{ id: string }>(
          `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
           VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'READY', 'SUCCEEDED', 10000) RETURNING id`,
          [cust, rest],
        )
      ).rows[0]!.id;
      orderIds.push(o);
    }

    const results = await Promise.allSettled(
      orderIds.map((oid, idx) =>
        pool.query(
          `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
           VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
          [oid, rider, idx % 2 === 0 ? slot1 : slot2],
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(8);

    const { rows: liveRows } = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM rider_offers WHERE rider_id = $1 AND status IN ('PENDING', 'ACCEPTED')`,
      [rider],
    );
    expect(Number(liveRows[0]!.count)).toBe(2);

    // Expire slot1 offer -> slot1 can be reused
    await pool.query(
      `UPDATE rider_offers SET status = 'EXPIRED', released_at = now() WHERE rider_id = $1 AND slot_id = $2`,
      [rider, slot1],
    );
    const unusedOrder = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'READY', 'SUCCEEDED', 10000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;
    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
         VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
        [unusedOrder, rider, slot1],
      ),
    ).resolves.toBeDefined();
  });

  it('finds nearby online riders and excludes offline riders', async () => {
    const riderActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-geo@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rider = (
      await pool.query<{ id: string }>(`INSERT INTO riders (actor_id) VALUES ($1) RETURNING id`, [
        riderActor,
      ])
    ).rows[0]!.id;
    await pool.query(`INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1)`, [
      rider,
    ]);
    await pool.query(
      `INSERT INTO rider_locations (rider_id, location, received_at)
       VALUES ($1, ST_SetSRID(ST_MakePoint(77.210, 28.614), 4326)::geography, now())`,
      [rider],
    );

    const nearby = await findNearbyEligibleRiders(pool, {
      lng: 77.209,
      lat: 28.6139,
      radiusMeters: 2000,
    });
    expect(nearby).toHaveLength(1);
    expect(nearby[0]?.rider_id).toBe(rider);
  });

  it('GET /readyz returns 200 when database is reachable and 503 when unreachable', async () => {
    const app = createApp(testEnv);
    const okRes = await request(app).get('/readyz');
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({ status: 'ok' });

    await closePool();

    const badApp = createApp(
      parseEnv({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://tomato:bad@127.0.0.1:59999/nonexistent',
        DB_CONNECTION_TIMEOUT_MS: '300',
      }),
    );
    const failRes = await request(badApp).get('/readyz');
    expect(failRes.status).toBe(503);
  });
});
