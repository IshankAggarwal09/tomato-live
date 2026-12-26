import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool, createPool } from '../../src/db/pool.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool, testDbUrl } = createSafeTestPool();

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  TEST_DATABASE_URL: testDbUrl,
  JWT_SECRET: 'integration-test-jwt-secret-at-least-32-chars',
  ENABLE_EVAL: 'true',
  RATE_LIMIT_ENABLED: 'true',
  RATE_LIMIT_PROFILE_MAX: '10',
  RATE_LIMIT_PROFILE_WINDOW_SECONDS: '60',
  RATE_LIMIT_ORDER_CREATE_MAX: '5',
  RATE_LIMIT_ORDER_CREATE_WINDOW_SECONDS: '60',
});

const app = createApp(env, pool);

describe('Distributed PostgreSQL Rate Limiting Integration Tests', () => {
  beforeAll(async () => {
    await runMigrations(pool, 'up');
  });

  afterAll(async () => {
    await closePool();
    await pool.end();
  });

  beforeEach(async () => {
    await cleanupTestDatabase(pool);
  });

  it('TEST B: enforces exact quota of 10 across 100 concurrent requests with 90 HTTP 429s', async () => {
    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 0,
        restaurants: 0,
        customers: 1,
        near: { lat: 28.6139, lng: 77.209 },
        rider_capacity: 2,
      });
    const token = evalRes.body.customers[0].token as string;

    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`),
      ),
    );

    const okCount = results.filter((r) => r.status === 200).length;
    const limitedCount = results.filter((r) => r.status === 429).length;
    const errCount = results.filter((r) => r.status >= 500).length;

    expect(okCount).toBe(10);
    expect(limitedCount).toBe(90);
    expect(errCount).toBe(0);

    const rejected = results.find((r) => r.status === 429)!;
    expect(rejected.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(rejected.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(rejected.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('TEST C, D, E: enforces shared quota across two app instances, actor isolation, and policy isolation', async () => {
    const pool2 = createPool(env);
    const app2 = createApp(env, pool2);

    try {
      const evalRes = await request(app)
        .post('/api/eval/actors')
        .send({
          riders: 0,
          restaurants: 1,
          customers: 2,
          near: { lat: 28.6139, lng: 77.209 },
          rider_capacity: 2,
        });
      const tokenA = evalRes.body.customers[0].token as string;
      const tokenB = evalRes.body.customers[1].token as string;
      const restId = evalRes.body.restaurants[0].id as string;

      // Alternate 12 requests between app and app2 for Customer A (limit 10)
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) {
        const target = i % 2 === 0 ? app : app2;
        const r = await request(target)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${tokenA}`);
        statuses.push(r.status);
      }
      expect(statuses.filter((s) => s === 200).length).toBe(10);
      expect(statuses.filter((s) => s === 429).length).toBe(2);

      // Customer B remains unaffected
      const resB = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tokenB}`);
      expect(resB.status).toBe(200);

      // Customer A can still create orders (separate policy)
      const orderRes = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Idempotency-Key', 'rl-policy-iso-1')
        .send({
          restaurant_id: restId,
          items: [{ sku: 'ITEM-1', quantity: 1 }],
          delivery_location: { lat: 28.62, lng: 77.21 },
        });
      expect(orderRes.status).toBe(201);
    } finally {
      await pool2.end();
    }
  });
});
