import type { Pool } from 'pg';
import { parseEnv } from '../../src/config/env.js';
import { createPool } from '../../src/db/pool.js';

export function getSafeTestDbUrl(): string {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (!testDbUrl) {
    throw new Error('TEST_DATABASE_URL must be explicitly set for integration tests');
  }
  if (testDbUrl === process.env.DATABASE_URL || testDbUrl === process.env.DIRECT_DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must be distinct from DATABASE_URL and DIRECT_DATABASE_URL');
  }
  return testDbUrl;
}

export function createSafeTestPool(): { pool: Pool; testDbUrl: string } {
  const testDbUrl = getSafeTestDbUrl();
  const testEnv = parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: testDbUrl,
    TEST_DATABASE_URL: testDbUrl,
  });
  return { pool: createPool(testEnv, testDbUrl), testDbUrl };
}

export async function assertTestDatabase(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ db: string }>('SELECT current_database() AS db');
  const dbName = rows[0]?.db;
  if (dbName !== 'tomato_live_test') {
    throw new Error(`Refusing destructive cleanup on unexpected database: ${dbName}`);
  }
}

export async function cleanupTestDatabase(pool: Pool): Promise<void> {
  await assertTestDatabase(pool);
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
