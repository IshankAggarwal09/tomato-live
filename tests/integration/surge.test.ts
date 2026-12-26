import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { closePool } from '../../src/db/pool.js';
import { processSingleDispatchJob } from '../../src/modules/dispatch/dispatch.service.js';
import { getDispatchPressureSnapshot } from '../../src/modules/surge/surge.repository.js';
import type { SurgeConfig } from '../../src/modules/surge/surge.types.js';
import { cleanupTestDatabase, createSafeTestPool } from './dbTestHelper.js';

const { pool } = createSafeTestPool();

const surgeConfig: SurgeConfig = {
  enabled: true,
  zoneRadiusMeters: 5000,
  busyRatio: 1,
  highRatio: 2,
  criticalRatio: 4,
  highRadiusMultiplier: 1.25,
  criticalRadiusMultiplier: 1.5,
  maxRadiusMeters: 7500,
  busyRetryCapMs: 10000,
  highRetryCapMs: 5000,
  criticalRetryCapMs: 3000,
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

async function createRider(opts: {
  lat: number;
  lng: number;
  capacity: number;
  isActive?: boolean;
  actorActive?: boolean;
  staleSeconds?: number;
}): Promise<string> {
  const actorRes = await pool.query<{ id: string }>(
    `INSERT INTO actors (role, email, password_hash, is_active)
     VALUES ('RIDER', $1, 'test-hash', $2) RETURNING id`,
    [`surge-rider-${crypto.randomUUID()}@test.local`, opts.actorActive ?? true],
  );
  const riderRes = await pool.query<{ id: string }>(
    `INSERT INTO riders (actor_id, is_active) VALUES ($1, $2) RETURNING id`,
    [actorRes.rows[0]!.id, opts.isActive ?? true],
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
     VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
       statement_timestamp() - ($4::int * interval '1 second'))`,
    [riderId, opts.lng, opts.lat, opts.staleSeconds ?? 0],
  );
  return riderId;
}

async function createRestaurant(lat: number, lng: number): Promise<string> {
  const actorRes = await pool.query<{ id: string }>(
    `INSERT INTO actors (role, email, password_hash, is_active)
     VALUES ('RESTAURANT', $1, 'test-hash', true) RETURNING id`,
    [`surge-rest-${crypto.randomUUID()}@test.local`],
  );
  const restRes = await pool.query<{ id: string }>(
    `INSERT INTO restaurants (actor_id, name, location)
     VALUES ($1, 'Surge Rest', ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) RETURNING id`,
    [actorRes.rows[0]!.id, lng, lat],
  );
  return restRes.rows[0]!.id;
}

async function createOrder(opts: {
  restaurantId: string;
  status?: string;
  paymentStatus?: string;
  withJob?: boolean;
}): Promise<{ orderId: string; jobId: string | null }> {
  const custRes = await pool.query<{ id: string }>(
    `INSERT INTO actors (role, email, password_hash, is_active)
     VALUES ('CUSTOMER', $1, 'test-hash', true) RETURNING id`,
    [`surge-cust-${crypto.randomUUID()}@test.local`],
  );
  const orderRes = await pool.query<{ id: string }>(
    `INSERT INTO orders (customer_id, restaurant_id, status, payment_status, delivery_location, total_minor)
     VALUES ($1, $2, $3, $4, ST_SetSRID(ST_MakePoint(77.595, 12.975), 4326)::geography, 25000)
     RETURNING id`,
    [
      custRes.rows[0]!.id,
      opts.restaurantId,
      opts.status ?? 'READY',
      opts.paymentStatus ?? 'SUCCEEDED',
    ],
  );
  const orderId = orderRes.rows[0]!.id;
  let jobId: string | null = null;
  if (opts.withJob) {
    const jobRes = await pool.query<{ id: string }>(
      `INSERT INTO dispatch_jobs (order_id, status, run_at, round, generation)
       VALUES ($1, 'PENDING', statement_timestamp(), 1, 1) RETURNING id`,
      [orderId],
    );
    jobId = jobRes.rows[0]!.id;
  }
  return { orderId, jobId };
}

describe('Bonus 3A Surge-Aware Dispatch Integration Tests', () => {
  it('TEST B, C, D, E: counts genuine demand/supply, excludes offline/inactive, and isolates zones', async () => {
    const restA = await createRestaurant(12.9716, 77.5946);
    const restB = await createRestaurant(13.5, 78.5); // distant unrelated zone

    await createOrder({ restaurantId: restA, status: 'READY', paymentStatus: 'SUCCEEDED' });
    await createOrder({ restaurantId: restA, status: 'READY', paymentStatus: 'PENDING' }); // unpaid
    await createOrder({ restaurantId: restA, status: 'PLACED', paymentStatus: 'SUCCEEDED' }); // not ready
    await createOrder({ restaurantId: restB, status: 'READY', paymentStatus: 'SUCCEEDED' }); // other zone

    await createRider({ lat: 12.9716, lng: 77.5946, capacity: 2 }); // 2 slots
    await createRider({ lat: 12.9716, lng: 77.5946, capacity: 2, staleSeconds: 65 }); // offline
    await createRider({ lat: 12.9716, lng: 77.5946, capacity: 2, isActive: false }); // inactive

    const snapA = await getDispatchPressureSnapshot(pool, {
      lat: 12.9716,
      lng: 77.5946,
      radiusMeters: 5000,
      config: surgeConfig,
    });
    expect(snapA.waitingOrders).toBe(1);
    expect(snapA.onlineRiders).toBe(1);
    expect(snapA.availableCapacitySlots).toBe(2);
    expect(snapA.pressureLevel).toBe('NORMAL');

    const snapB = await getDispatchPressureSnapshot(pool, {
      lat: 13.5,
      lng: 78.5,
      radiusMeters: 5000,
      config: surgeConfig,
    });
    expect(snapB.waitingOrders).toBe(1);
    expect(snapB.onlineRiders).toBe(0);
    expect(snapB.pressureLevel).toBe('BUSY');
  });

  it('TEST F & G: expands radius under SURGE/CRITICAL and enforces hard maxRadiusMeters', async () => {
    const rest = await createRestaurant(12.9716, 77.5946);
    // Rider at ~6000m north (0.054 deg lat ~ 6000m) -> outside 5000m, inside 7500m
    const rider6km = await createRider({ lat: 13.0256, lng: 77.5946, capacity: 2 });

    // Create 3 waiting orders (0 local slots -> CRITICAL)
    const o1 = await createOrder({ restaurantId: rest, withJob: true });
    await createOrder({ restaurantId: rest });
    await createOrder({ restaurantId: rest });

    // With surge enabled, o1 expands to 7500m and finds rider6km
    const res = await processSingleDispatchJob(pool, o1.jobId!, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      surge: surgeConfig,
    });
    expect(res.outcome).toBe('OFFER_CREATED');
    if (res.outcome === 'OFFER_CREATED') {
      expect(res.riderId).toBe(rider6km);
    }

    // Rider beyond 7500m (0.09 deg ~ 10km) must NEVER be offered
    await cleanupTestDatabase(pool);
    const rest2 = await createRestaurant(12.9716, 77.5946);
    await createRider({ lat: 13.0616, lng: 77.5946, capacity: 2 });
    const oFar = await createOrder({ restaurantId: rest2, withJob: true });
    await createOrder({ restaurantId: rest2 });
    const resFar = await processSingleDispatchJob(pool, oFar.jobId!, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      surge: surgeConfig,
    });
    expect(resFar.outcome).toBe('NO_RIDERS_AVAILABLE');
  });

  it('TEST L: preserves base radius when SURGE_ENABLED=false', async () => {
    const rest = await createRestaurant(12.9716, 77.5946);
    await createRider({ lat: 13.0256, lng: 77.5946, capacity: 2 }); // 6km away
    const o1 = await createOrder({ restaurantId: rest, withJob: true });
    await createOrder({ restaurantId: rest });

    const res = await processSingleDispatchJob(pool, o1.jobId!, {
      radiusMeters: 5000,
      retryBackoffMs: 3000,
      surge: { ...surgeConfig, enabled: false },
    });
    expect(res.outcome).toBe('NO_RIDERS_AVAILABLE');
  });
});
