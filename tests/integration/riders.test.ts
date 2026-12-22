import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { findNearbyEligibleRiders } from '../../src/db/queries/nearbyRiders.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool, testDbUrl } = createSafeTestPool();

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: 'integration-test-jwt-secret-at-least-32-chars',
  ENABLE_EVAL: 'true',
});

const app = createApp(env);

describe('M3 Rider Location Ingestion & Nearest-Rider Eligibility', () => {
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

  it('enforces rider auth, ownership, and coordinate validation on POST /api/riders/:id/location', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 2,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });

    const rider1 = evalRes.body.riders[0];
    const rider2 = evalRes.body.riders[1];
    const custToken = evalRes.body.customers[0].token as string;

    // Missing JWT -> 401
    expect(
      (await request(app).post(`/api/riders/${rider1.id}/location`).send({ lat: 0, lng: 0 }))
        .status,
    ).toBe(401);

    // Customer role -> 403
    expect(
      (
        await request(app)
          .post(`/api/riders/${rider1.id}/location`)
          .set('Authorization', `Bearer ${custToken}`)
          .send({ lat: 0, lng: 0 })
      ).status,
    ).toBe(403);

    // Cross-rider ownership -> 403
    expect(
      (
        await request(app)
          .post(`/api/riders/${rider2.id}/location`)
          .set('Authorization', `Bearer ${rider1.token}`)
          .send({ lat: 0, lng: 0 })
      ).status,
    ).toBe(403);

    // Invalid coordinates -> 422
    expect(
      (
        await request(app)
          .post(`/api/riders/${rider1.id}/location`)
          .set('Authorization', `Bearer ${rider1.token}`)
          .send({ lat: 95, lng: 77.2 })
      ).status,
    ).toBe(422);

    // Zero coordinates -> 200
    const zeroRes = await request(app)
      .post(`/api/riders/${rider1.id}/location`)
      .set('Authorization', `Bearer ${rider1.token}`)
      .send({ lat: 0, lng: 0 });
    expect(zeroRes.status).toBe(200);
    expect(zeroRes.body.location).toEqual({ lat: 0, lng: 0 });
    expect(zeroRes.body.online).toBe(true);

    // Repeated updates keep 1 row in rider_locations
    await request(app)
      .post(`/api/riders/${rider1.id}/location`)
      .set('Authorization', `Bearer ${rider1.token}`)
      .send({ lat: 28.6139, lng: 77.209 });

    const { rows } = await pool.query<{ count: string }>(
      'SELECT count(*) AS count FROM rider_locations WHERE rider_id = $1',
      [rider1.id],
    );
    expect(Number(rows[0]!.count)).toBe(1);
  });

  it('enforces exact 60-second offline boundary, active actor check, and deterministic nearest-rider ordering', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 3,
        restaurants: 0,
        customers: 0,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });

    const [r1, r2, r3] = evalRes.body.riders as Array<{ id: string; token: string }>;
    const refTime = new Date('2026-06-01T12:00:00.000Z');

    // r1: 59s old (online), r2: exactly 60s old (offline), r3: 61s old (offline)
    await pool.query(
      `UPDATE rider_locations SET location = ST_SetSRID(ST_MakePoint(77.209, 28.6139), 4326)::geography, received_at = $2 WHERE rider_id = $1`,
      [r1!.id, new Date(refTime.getTime() - 59_000)],
    );
    await pool.query(
      `UPDATE rider_locations SET location = ST_SetSRID(ST_MakePoint(77.209, 28.6139), 4326)::geography, received_at = $2 WHERE rider_id = $1`,
      [r2!.id, new Date(refTime.getTime() - 60_000)],
    );
    await pool.query(
      `UPDATE rider_locations SET location = ST_SetSRID(ST_MakePoint(77.209, 28.6139), 4326)::geography, received_at = $2 WHERE rider_id = $1`,
      [r3!.id, new Date(refTime.getTime() - 61_000)],
    );

    const eligible = await findNearbyEligibleRiders(pool, {
      lng: 77.209,
      lat: 28.6139,
      radiusMeters: 2000,
      asOf: refTime,
    });
    expect(eligible.map((e) => e.rider_id)).toEqual([r1!.id]);

    // Deactivate r1's linked actor -> excluded
    await pool.query(
      `UPDATE actors SET is_active = false WHERE id = (SELECT actor_id FROM riders WHERE id = $1)`,
      [r1!.id],
    );
    const afterDeactivate = await findNearbyEligibleRiders(pool, {
      lng: 77.209,
      lat: 28.6139,
      radiusMeters: 2000,
      asOf: refTime,
    });
    expect(afterDeactivate).toHaveLength(0);
  });

  it('handles 20 concurrent location updates for one rider cleanly', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 0,
        customers: 0,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 1,
      });
    const rider = evalRes.body.riders[0];

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        request(app)
          .post(`/api/riders/${rider.id}/location`)
          .set('Authorization', `Bearer ${rider.token}`)
          .send({ lat: 28.6139 + i * 0.0001, lng: 77.209 }),
      ),
    );
    expect(responses.every((r) => r.status === 200)).toBe(true);

    const { rows } = await pool.query<{ count: string; rev: number }>(
      'SELECT count(*) AS count, max(revision)::int AS rev FROM rider_locations WHERE rider_id = $1',
      [rider.id],
    );
    expect(Number(rows[0]!.count)).toBe(1);
    expect(rows[0]!.rev).toBeGreaterThanOrEqual(2);
  });

  it('orders multiple eligible riders by distance, breaks ties deterministically, and excludes outside-radius riders', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 3,
        restaurants: 0,
        customers: 0,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });

    const [r1, r2, r3] = evalRes.body.riders as Array<{ id: string }>;
    const refTime = new Date('2026-06-01T12:00:00.000Z');

    // r1 and r2 at exact same location (0m), r3 at ~1.1km away
    await pool.query(
      `UPDATE rider_locations SET location = ST_SetSRID(ST_MakePoint(77.209, 28.6139), 4326)::geography, received_at = $2 WHERE rider_id = ANY($1::uuid[])`,
      [[r1!.id, r2!.id], refTime],
    );
    await pool.query(
      `UPDATE rider_locations SET location = ST_SetSRID(ST_MakePoint(77.219, 28.6139), 4326)::geography, received_at = $2 WHERE rider_id = $1`,
      [r3!.id, refTime],
    );

    const within500m = await findNearbyEligibleRiders(pool, {
      lng: 77.209,
      lat: 28.6139,
      radiusMeters: 500,
      asOf: refTime,
    });
    const expectedTiedOrder = [r1!.id, r2!.id].sort();
    expect(within500m.map((e) => e.rider_id)).toEqual(expectedTiedOrder);

    const within2km = await findNearbyEligibleRiders(pool, {
      lng: 77.209,
      lat: 28.6139,
      radiusMeters: 2000,
      asOf: refTime,
    });
    expect(within2km.map((e) => e.rider_id)).toEqual([...expectedTiedOrder, r3!.id]);
  });
});
