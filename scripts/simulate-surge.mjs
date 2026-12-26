import { strict as assert } from 'node:assert';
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

async function main() {
  await runMigrations(pool);
  await cleanupTestDatabase(pool);

  const restActor = await pool.query(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('RESTAURANT', 'sim-surge-rest@test.local', 'h', true) RETURNING id`,
  );
  const restRes = await pool.query(
    `INSERT INTO restaurants (actor_id, name, location) VALUES ($1, 'Surge Sim Rest', ST_SetSRID(ST_MakePoint(77.5946, 12.9716), 4326)::geography) RETURNING id`,
    [restActor.rows[0].id],
  );
  const restId = restRes.rows[0].id;

  // Rider at ~6000m north (outside 5000m base radius, inside 7500m surge radius)
  const riderActor = await pool.query(
    `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('RIDER', 'sim-surge-rider@test.local', 'h', true) RETURNING id`,
  );
  const riderRes = await pool.query(
    `INSERT INTO riders (actor_id, is_active) VALUES ($1, true) RETURNING id`,
    [riderActor.rows[0].id],
  );
  const riderId = riderRes.rows[0].id;
  await pool.query(
    `INSERT INTO rider_capacity_slots (rider_id, slot_number) VALUES ($1, 1), ($1, 2)`,
    [riderId],
  );
  await pool.query(
    `INSERT INTO rider_locations (rider_id, location, received_at) VALUES ($1, ST_SetSRID(ST_MakePoint(77.5946, 13.0256), 4326)::geography, statement_timestamp())`,
    [riderId],
  );

  // Create 3 READY paid orders to trigger CRITICAL local pressure (0 local slots)
  const jobIds = [];
  for (let i = 0; i < 3; i++) {
    const cust = await pool.query(
      `INSERT INTO actors (role, email, password_hash, is_active) VALUES ('CUSTOMER', $1, 'h', true) RETURNING id`,
      [`sim-surge-cust-${i}@test.local`],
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
    jobIds.push(job.rows[0].id);
  }

  const snap = await getDispatchPressureSnapshot(pool, {
    lat: 12.9716,
    lng: 77.5946,
    radiusMeters: 5000,
    config: surgeConfig,
  });
  const decision = evaluateSurgePolicy(
    {
      waitingOrders: snap.waitingOrders,
      availableCapacitySlots: snap.availableCapacitySlots,
      baseRadiusMeters: 5000,
    },
    surgeConfig,
  );

  const t0 = performance.now();
  const outcome = await processSingleDispatchJob(pool, jobIds[0], {
    radiusMeters: 5000,
    retryBackoffMs: 3000,
    surge: surgeConfig,
  });
  const latencyMs = Math.round(performance.now() - t0);

  assert.equal(outcome.outcome, 'OFFER_CREATED', `Expected OFFER_CREATED, got ${outcome.outcome}`);
  assert.equal(outcome.riderId, riderId);

  console.log(
    JSON.stringify(
      {
        verdict: 'PASS',
        waitingOrders: snap.waitingOrders,
        onlineRiders: snap.onlineRiders,
        availableSlots: snap.availableCapacitySlots,
        pressureLevel: decision.pressureLevel,
        baseRadiusMeters: 5000,
        effectiveRadiusMeters: decision.effectiveRadiusMeters,
        selectedRiderId: outcome.riderId,
        offerCreationLatencyMs: latencyMs,
        outcome: outcome.outcome,
      },
      null,
      2,
    ),
  );

  await cleanupTestDatabase(pool);
  await closePool(pool);
}

main().catch(async (err) => {
  console.error('FAIL:', err);
  await closePool(pool);
  process.exit(1);
});
