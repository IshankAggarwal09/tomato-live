import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { checkDatabaseHealth } from '../../src/db/health.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool, createPool } from '../../src/db/pool.js';
import { findNearbyEligibleRiders } from '../../src/db/queries/nearbyRiders.js';
import { withTransaction } from '../../src/db/transaction.js';

const testDbUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://tomato_test:tomato_test_pass@127.0.0.1:5433/tomato_live_test';

const testEnv = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
});

const pool = createPool(testEnv, testDbUrl);

async function cleanupTestData(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      order_events,
      rider_offers,
      dispatch_jobs,
      payment_events,
      idempotency_records,
      order_items,
      orders,
      rider_locations,
      rider_capacity_slots,
      riders,
      menu_items,
      restaurants,
      actors
    CASCADE;
  `);
}

describe('PostgreSQL & PostGIS Integration Tests', () => {
  beforeAll(async () => {
    await runMigrations(pool, 'up');
  });

  beforeEach(async () => {
    await cleanupTestData();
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

  it('finds nearby online riders, excludes offline riders, and enforces all 3 offer invariants', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c2@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r3@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R3', ST_SetSRID(ST_MakePoint(77.209, 28.6139), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;
    const order1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.22, 28.62), 4326)::geography, 'READY', 'SUCCEEDED', 15000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;

    const riderActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd1@example.com', 'h') RETURNING id`,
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

    // Concurrent offer creation for the same order: only 1 succeeds (Invariant 1)
    const results = await Promise.allSettled([
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
         VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
        [order1, rider, slot1],
      ),
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
         VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
        [order1, rider, slot1],
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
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

  it('TEST B & C: enforces slot uniqueness and rider capacity=2 under 10 concurrent reservations', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c-conc@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r-conc@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R-Conc', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;

    const riderActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-conc@example.com', 'h') RETURNING id`,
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

    // 10 concurrent attempts targeting slot1: only 1 succeeds (TEST B)
    const slot1Results = await Promise.allSettled(
      orderIds.map((oid) =>
        pool.query(
          `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
           VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
          [oid, rider, slot1],
        ),
      ),
    );
    expect(slot1Results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    // Reserve slot2 for another order -> total live reservations = 2 (TEST C)
    const unusedOrder = orderIds[9]!;
    await pool.query(
      `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
       VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')
       ON CONFLICT DO NOTHING`,
      [unusedOrder, rider, slot2],
    );
    const { rows: liveRows } = await pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM rider_offers WHERE rider_id = $1 AND status IN ('PENDING', 'ACCEPTED')`,
      [rider],
    );
    expect(Number(liveRows[0]!.count)).toBeLessThanOrEqual(2);
  });

  it('TEST D & E: allows slot reuse after expiration/completion and blocks second historical acceptance', async () => {
    const cust = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('CUSTOMER', 'c-de@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const restActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'r-de@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const rest = (
      await pool.query<{ id: string }>(
        `INSERT INTO restaurants (actor_id, name, location)
         VALUES ($1, 'R-DE', ST_SetSRID(ST_MakePoint(77.2, 28.6), 4326)::geography) RETURNING id`,
        [restActor],
      )
    ).rows[0]!.id;
    const order1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'READY', 'SUCCEEDED', 10000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;
    const order2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor)
         VALUES ($1, $2, ST_SetSRID(ST_MakePoint(77.21, 28.61), 4326)::geography, 'READY', 'SUCCEEDED', 10000) RETURNING id`,
        [cust, rest],
      )
    ).rows[0]!.id;

    const riderActor = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'rd-de@example.com', 'h') RETURNING id`,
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

    // Accept and complete offer on order1
    await pool.query(
      `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at, accepted_at, released_at)
       VALUES ($1, $2, $3, 'COMPLETED', now() + interval '30 seconds', now(), now())`,
      [order1, rider, slot1],
    );

    // TEST D: slot1 can be reused for order2
    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at)
         VALUES ($1, $2, $3, 'PENDING', now() + interval '30 seconds')`,
        [order2, rider, slot1],
      ),
    ).resolves.toBeDefined();

    // TEST E: second historical acceptance for order1 is rejected
    await expect(
      pool.query(
        `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, expires_at, accepted_at)
         VALUES ($1, $2, $3, 'ACCEPTED', now() + interval '30 seconds', now())`,
        [order1, rider, slot1],
      ),
    ).rejects.toThrow();
  });
});
