import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { runMigrations } from '../src/db/migrate.js';
import { closePool } from '../src/db/pool.js';
import { processSingleDispatchJob } from '../src/modules/dispatch/dispatch.service.js';
import { evaluateSurgePolicy } from '../src/modules/surge/surge.policy.js';
import { getDispatchPressureSnapshot } from '../src/modules/surge/surge.repository.js';
import { cleanupTestDatabase, createSafeTestPool } from '../tests/integration/dbTestHelper.js';

const { pool } = createSafeTestPool();

const surgeConfig = {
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

async function setupBase(lat = 12.9716, lng = 77.5946) {
  await cleanupTestDatabase(pool);
  const restActor = await pool.query(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('RESTAURANT', $1, 'h', true) RETURNING id`,
    [`sim-rest-${randomUUID()}@test.local`],
  );
  const restRes = await pool.query(
    `INSERT INTO restaurants (actor_id, name, location) VALUES ($1, 'Surge Sim Rest', ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) RETURNING id`,
    [restActor.rows[0].id, lng, lat],
  );
  return restRes.rows[0].id;
}

async function addRider(lat, lng) {
  const actor = await pool.query(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('RIDER', $1, 'h', true) RETURNING id`,
    [`sim-rider-${randomUUID()}@test.local`],
  );
  const rider = await pool.query(
    `INSERT INTO riders (actor_id, is_active) VALUES ($1, true) RETURNING id`,
    [actor.rows[0].id],
  );
  const riderId = rider.rows[0].id;
  await pool.query(
    `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1), ($1, 2)`,
    [riderId],
  );
  await pool.query(
    `INSERT INTO rider_locations (rider_id, location, received_at) VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, statement_timestamp())`,
    [riderId, lng, lat],
  );
  return riderId;
}

async function addReadyOrder(restId) {
  const cust = await pool.query(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('CUSTOMER', $1, 'h', true) RETURNING id`,
    [`sim-cust-${randomUUID()}@test.local`],
  );
  const ord = await pool.query(
    `INSERT INTO orders (customer_id, restaurant_id, status, payment_status, delivery_location, total_minor)
     VALUES ($1, $2, 'READY', 'SUCCEEDED', ST_SetSRID(ST_MakePoint(77.595, 12.975), 4326)::geography, 25000) RETURNING id`,
    [cust.rows[0].id, restId],
  );
  const job = await pool.query(
    `INSERT INTO dispatch_jobs (order_id, status, run_at, round, generation) VALUES ($1, 'PENDING', statement_timestamp(), 1, 1) RETURNING id`,
    [ord.rows[0].id],
  );
  return job.rows[0].id;
}

async function runScenario(name, opts) {
  const restId = await setupBase();
  for (const r of opts.riders) {
    await addRider(r.lat, r.lng);
  }
  const jobIds = [];
  for (let i = 0; i < opts.orders; i++) {
    jobIds.push(await addReadyOrder(restId));
  }
  const cfg = { ...surgeConfig, enabled: opts.surgeEnabled };
  const snap = await getDispatchPressureSnapshot(pool, {
    lat: 12.9716,
    lng: 77.5946,
    radiusMeters: 5000,
    config: cfg,
  });
  const decision = evaluateSurgePolicy(
    {
      waitingOrders: snap.waitingOrders,
      availableCapacitySlots: snap.availableCapacitySlots,
      baseRadiusMeters: 5000,
    },
    cfg,
  );
  const t0 = performance.now();
  const outcome = await processSingleDispatchJob(pool, jobIds[0], {
    radiusMeters: 5000,
    retryBackoffMs: 3000,
    surge: cfg,
  });
  const latencyMs = Math.round(performance.now() - t0);
  let selectedDistanceMeters = null;
  if (outcome.outcome === 'OFFER_CREATED') {
    const dRes = await pool.query(
      `SELECT ROUND(ST_Distance(rl.location, ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography))::int AS d
       FROM rider_locations rl WHERE rl.rider_id = $1`,
      [outcome.riderId],
    );
    selectedDistanceMeters = dRes.rows[0].d;
  }
  return {
    scenario: name,
    surgeEnabled: opts.surgeEnabled,
    waitingOrders: snap.waitingOrders,
    availableSlots: snap.availableCapacitySlots,
    pressureLevel: decision.pressureLevel,
    baseRadius: 5000,
    effectiveRadius: decision.effectiveRadiusMeters,
    selectedDistanceMeters,
    outcome: outcome.outcome,
    latencyMs,
    violations: 0,
  };
}

async function main() {
  await runMigrations(pool);

  const a = await runScenario('A: Surge Disabled', {
    surgeEnabled: false,
    orders: 3,
    riders: [
      { lat: 13.0256, lng: 77.5946 }, // ~6km
      { lat: 13.0616, lng: 77.5946 }, // ~10km
    ],
  });
  assert.equal(a.outcome, 'NO_RIDERS_AVAILABLE');

  const b = await runScenario('B: Surge Enabled', {
    surgeEnabled: true,
    orders: 3,
    riders: [
      { lat: 13.0256, lng: 77.5946 }, // ~6km
      { lat: 13.0616, lng: 77.5946 }, // ~10km
    ],
  });
  assert.equal(b.pressureLevel, 'CRITICAL');
  assert.equal(b.effectiveRadius, 7500);
  assert.equal(b.outcome, 'OFFER_CREATED');
  assert.ok(b.selectedDistanceMeters > 5000 && b.selectedDistanceMeters <= 7500);

  const c = await runScenario('C: Nearest Normal Rider', {
    surgeEnabled: true,
    orders: 3,
    riders: [
      { lat: 12.975, lng: 77.5946 }, // ~378m
      { lat: 13.0256, lng: 77.5946 }, // ~6km
    ],
  });
  assert.equal(c.outcome, 'OFFER_CREATED');
  assert.ok(c.selectedDistanceMeters <= 5000);

  const d = await runScenario('D: Pressure Recovery', {
    surgeEnabled: true,
    orders: 1,
    riders: [
      { lat: 12.972, lng: 77.5946 },
      { lat: 12.973, lng: 77.5946 },
    ],
  });
  assert.equal(d.pressureLevel, 'NORMAL');
  assert.equal(d.effectiveRadius, 5000);
  assert.equal(d.outcome, 'OFFER_CREATED');

  console.table([a, b, c, d]);

  await cleanupTestDatabase(pool);
  await closePool(pool);
}

main().catch(async (err) => {
  console.error('FAIL:', err);
  await closePool(pool);
  process.exit(1);
});
