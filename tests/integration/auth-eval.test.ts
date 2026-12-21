import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { signAccessToken } from '../../src/modules/auth/jwt.js';
import { createEvalActors } from '../../src/modules/eval/eval.service.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool, testDbUrl } = createSafeTestPool();
const jwtSecret = 'integration-test-jwt-secret-at-least-32-chars';

const evalEnabledEnv = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: jwtSecret,
  ENABLE_EVAL: 'true',
});

const evalDisabledEnv = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: jwtSecret,
  ENABLE_EVAL: 'false',
});

describe('Auth & Evaluation Actors Integration Tests', () => {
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

  it('returns 404 when ENABLE_EVAL=false and creates no records', async () => {
    const app = createApp(evalDisabledEnv);
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    expect(res.status).toBe(404);
    const { rows } = await pool.query<{ count: string }>('SELECT count(*) AS count FROM actors');
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it('creates actors, slots, locations, and valid JWTs when ENABLE_EVAL=true', async () => {
    const app = createApp(evalEnabledEnv);
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });

    expect(res.status).toBe(200);
    expect(res.body.riders).toHaveLength(2);
    expect(res.body.restaurants).toHaveLength(1);
    expect(res.body.customers).toHaveLength(2);

    const rider = res.body.riders[0];
    expect(rider.capacity).toBe(2);

    const meRider = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${rider.token}`);
    expect(meRider.status).toBe(200);
    expect(meRider.body.role).toBe('RIDER');
    expect(meRider.body.rider_id).toBe(rider.id);
    expect(meRider.body.capacity).toBe(2);

    const rest = res.body.restaurants[0];
    const meRest = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${rest.token}`);
    expect(meRest.status).toBe(200);
    expect(meRest.body.role).toBe('RESTAURANT');
    expect(meRest.body.restaurant_id).toBe(rest.id);

    const cust = res.body.customers[0];
    const meCust = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${cust.token}`);
    expect(meCust.status).toBe(200);
    expect(meCust.body.role).toBe('CUSTOMER');
    expect(meCust.body.id).toBe(cust.id);
  });

  it('rejects invalid payloads and admin injection with 422', async () => {
    const app = createApp(evalEnabledEnv);
    const badCoords = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 0,
        customers: 0,
        near: { lat: 95, lng: 77.2 },
        rider_capacity: 2,
      });
    expect(badCoords.status).toBe(422);

    const adminInject = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 1,
        restaurants: 0,
        customers: 0,
        near: { lat: 28.6, lng: 77.2 },
        rider_capacity: 2,
        admins: 1,
      });
    expect(adminInject.status).toBe(422);
  });

  it('rejects inactive actors and missing actors on /api/auth/me', async () => {
    const app = createApp(evalEnabledEnv);
    const missingToken = await signAccessToken(evalEnabledEnv, {
      actorId: '00000000-0000-4000-8000-000000000001',
      role: 'CUSTOMER',
    });
    const missingRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${missingToken}`);
    expect(missingRes.status).toBe(401);
  });

  it('handles large evaluation workload (100 riders, 10 restaurants, 300 customers)', async () => {
    const app = createApp(evalEnabledEnv);
    const start = performance.now();
    const res = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 100,
        restaurants: 10,
        customers: 300,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const elapsedMs = Math.round(performance.now() - start);
    expect(res.status).toBe(200);
    expect(res.body.riders).toHaveLength(100);
    expect(res.body.restaurants).toHaveLength(10);
    expect(res.body.customers).toHaveLength(300);
    expect(elapsedMs).toBeLessThan(10000);
  });

  it('rolls back all eval fixtures if JWT signing fails', async () => {
    const brokenEnv = { ...evalEnabledEnv, JWT_SECRET: undefined };
    await expect(
      createEvalActors(brokenEnv, pool, {
        riders: 2,
        restaurants: 1,
        customers: 2,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      }),
    ).rejects.toThrow(/JWT_SECRET/);

    const { rows } = await pool.query<{ count: string }>('SELECT count(*) AS count FROM actors');
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it('denies inactive actors and active actors with missing or inactive rider/restaurant profiles', async () => {
    const app = createApp(evalEnabledEnv);

    // 1. Inactive actor
    const inactiveActorId = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('CUSTOMER', 'inact@example.com', 'h', false) RETURNING id`,
      )
    ).rows[0]!.id;
    const inactiveToken = await signAccessToken(evalEnabledEnv, {
      actorId: inactiveActorId,
      role: 'CUSTOMER',
    });
    expect(
      (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${inactiveToken}`))
        .status,
    ).toBe(403);

    // 2. Active RIDER actor with inactive rider profile
    const riderActorId = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RIDER', 'inact-rider@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    await pool.query(`INSERT INTO riders (actor_id, is_active) VALUES ($1, false)`, [riderActorId]);
    const inactiveRiderToken = await signAccessToken(evalEnabledEnv, {
      actorId: riderActorId,
      role: 'RIDER',
    });
    expect(
      (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${inactiveRiderToken}`))
        .status,
    ).toBe(403);

    // 3. Active RESTAURANT actor with no restaurant profile
    const restActorId = (
      await pool.query<{ id: string }>(
        `INSERT INTO actors (role, email, password_hash) VALUES ('RESTAURANT', 'no-rest@example.com', 'h') RETURNING id`,
      )
    ).rows[0]!.id;
    const noRestToken = await signAccessToken(evalEnabledEnv, {
      actorId: restActorId,
      role: 'RESTAURANT',
    });
    expect(
      (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${noRestToken}`)).status,
    ).toBe(403);
  });
});
