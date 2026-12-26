import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { signAccessToken } from '../../src/modules/auth/jwt.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool, testDbUrl } = createSafeTestPool();
const jwtSecret = 'integration-test-jwt-secret-at-least-32-chars';

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: jwtSecret,
  ENABLE_EVAL: 'true',
  RATE_LIMIT_ENABLED: 'false',
});

const app = createApp(env);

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

describe('Admin Dispatch Pressure API Integration Tests', () => {
  it('enforces ADMIN RBAC, validates restaurant_id, and returns real pressure metrics', async () => {
    const adminActor = await pool.query<{ id: string }>(
      `INSERT INTO actors (role, email, password_hash, is_active)
       VALUES ('ADMIN', 'admin-pressure@test.local', 'h', true) RETURNING id`,
    );
    const adminToken = await signAccessToken(env, {
      actorId: adminActor.rows[0]!.id,
      role: 'ADMIN',
    });

    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        customers: 1,
        restaurants: 1,
        riders: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      });
    expect(evalRes.status).toBe(200);
    const rest = evalRes.body.restaurants[0];
    const cust = evalRes.body.customers[0];
    const rider = evalRes.body.riders[0];

    // 401 unauthenticated
    await request(app).get(`/api/admin/dispatch/pressure?restaurant_id=${rest.id}`).expect(401);

    // 403 non-admin roles
    await request(app)
      .get(`/api/admin/dispatch/pressure?restaurant_id=${rest.id}`)
      .set('Authorization', `Bearer ${cust.token}`)
      .expect(403);
    await request(app)
      .get(`/api/admin/dispatch/pressure?restaurant_id=${rest.id}`)
      .set('Authorization', `Bearer ${rest.token}`)
      .expect(403);
    await request(app)
      .get(`/api/admin/dispatch/pressure?restaurant_id=${rest.id}`)
      .set('Authorization', `Bearer ${rider.token}`)
      .expect(403);

    // 422 invalid restaurant_id
    await request(app)
      .get('/api/admin/dispatch/pressure?restaurant_id=not-a-uuid')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(422);

    // 404 unknown restaurant
    await request(app)
      .get('/api/admin/dispatch/pressure?restaurant_id=00000000-0000-4000-8000-000000000000')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(404);

    // 200 valid ADMIN request with 0 demand & 0 online supply
    const emptyRes = await request(app)
      .get(`/api/admin/dispatch/pressure?restaurant_id=${rest.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(emptyRes.headers['cache-control']).toBe('no-store');
    expect(emptyRes.body.restaurant_id).toBe(rest.id);
    expect(emptyRes.body.waiting_orders).toBe(0);
    expect(emptyRes.body.online_riders).toBe(1);
    expect(emptyRes.body.available_capacity_slots).toBe(2);
    expect(emptyRes.body.pressure_level).toBe('NORMAL');
    expect(emptyRes.body.pressure_ratio).toBe(0);
  });
});
