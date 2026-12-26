import type { DatabaseError, Pool } from 'pg';
import { findNearbyEligibleRiders } from '../../db/queries/nearbyRiders.js';
import { withDeadlockRetry } from '../../db/transaction.js';
import { logger } from '../../lib/logger.js';
import { getOrderBatchInput } from '../batching/batching.repository.js';
import { evaluateRiderBatchCompatibility } from '../batching/batching.service.js';
import type { BatchingConfig } from '../batching/batching.types.js';
import { evaluateSurgePolicy } from '../surge/surge.policy.js';
import { getDispatchPressureSnapshot } from '../surge/surge.repository.js';
import type { SurgeConfig } from '../surge/surge.types.js';

export interface DispatchOptions {
  radiusMeters: number;
  retryBackoffMs: number;
  batching?: BatchingConfig;
  surge?: SurgeConfig;
}

const PROGRESSIVE_BACKOFF_MS = [2000, 4000, 8000, 15000, 30000, 60000] as const;

export function getProgressiveBackoffMs(retryCount: number, baseMs: number): number {
  const idx = Math.min(retryCount, PROGRESSIVE_BACKOFF_MS.length - 1);
  return Math.max(baseMs, PROGRESSIVE_BACKOFF_MS[idx] ?? baseMs);
}

export type DispatchOutcome =
  | { outcome: 'MISSING_JOB' }
  | { outcome: 'COMPLETED_JOB' }
  | {
      outcome: 'OBSOLETE_GENERATION';
      currentGeneration: number;
      delaySeconds: number;
      isDue: boolean;
    }
  | { outcome: 'FUTURE_JOB'; delaySeconds: number; generation: number }
  | { outcome: 'LOCK_CONTENTION' }
  | { outcome: 'CANCELLED' }
  | { outcome: 'ALREADY_ASSIGNED' }
  | {
      outcome: 'OFFER_CREATED';
      offerId: string;
      riderId: string;
      orderId: string;
      nextGeneration: number;
      delaySeconds: number;
    }
  | { outcome: 'NO_RIDERS_AVAILABLE'; nextGeneration: number; delaySeconds: number };

export async function processSingleDispatchJob(
  pool: Pool,
  jobId: string,
  options: DispatchOptions,
  expectedGeneration?: number,
): Promise<DispatchOutcome> {
  return withDeadlockRetry(pool, async (client) => {
    const jobRes = await client.query<{
      id: string;
      order_id: string;
      round: number;
      generation: number;
      retry_count: number;
      status: string;
      is_due: boolean;
      delay_seconds: number;
    }>(
      `SELECT
         id, order_id, round, generation, retry_count, status,
         (run_at <= statement_timestamp()) AS is_due,
         GREATEST(1, CEIL(EXTRACT(EPOCH FROM (run_at - statement_timestamp()))))::int AS delay_seconds
       FROM dispatch_jobs
       WHERE id = $1
       FOR UPDATE SKIP LOCKED`,
      [jobId],
    );

    const job = jobRes.rows[0];
    if (!job) {
      const exists = await client.query<{ status: string }>(
        `SELECT status FROM dispatch_jobs WHERE id = $1`,
        [jobId],
      );
      if (!exists.rows[0]) {
        return { outcome: 'MISSING_JOB' };
      }
      return { outcome: 'LOCK_CONTENTION' };
    }

    if (job.status !== 'PENDING') {
      return { outcome: 'COMPLETED_JOB' };
    }
    if (expectedGeneration !== undefined && job.generation !== expectedGeneration) {
      return {
        outcome: 'OBSOLETE_GENERATION',
        currentGeneration: job.generation,
        delaySeconds: job.is_due ? 0 : job.delay_seconds,
        isDue: job.is_due,
      };
    }
    if (!job.is_due) {
      return { outcome: 'FUTURE_JOB', delaySeconds: job.delay_seconds, generation: job.generation };
    }

    const orderRes = await client.query<{
      id: string;
      status: string;
      payment_status: string;
      restaurant_id: string;
    }>(`SELECT id, status, payment_status, restaurant_id FROM orders WHERE id = $1 FOR UPDATE`, [
      job.order_id,
    ]);
    const order = orderRes.rows[0];
    if (!order || order.status !== 'READY' || order.payment_status !== 'SUCCEEDED') {
      await client.query(
        `UPDATE dispatch_jobs SET status = 'CANCELLED', updated_at = statement_timestamp() WHERE id = $1`,
        [job.id],
      );
      return { outcome: 'CANCELLED' };
    }

    const acceptedRes = await client.query<{ id: string }>(
      `SELECT id FROM rider_offers WHERE order_id = $1 AND accepted_at IS NOT NULL`,
      [order.id],
    );
    if (acceptedRes.rows[0]) {
      await client.query(
        `UPDATE dispatch_jobs SET status = 'COMPLETED', updated_at = statement_timestamp() WHERE id = $1`,
        [job.id],
      );
      return { outcome: 'ALREADY_ASSIGNED' };
    }

    const pendingRes = await client.query<{
      id: string;
      is_expired: boolean;
      delay_seconds: number;
    }>(
      `SELECT
         id,
         (expires_at <= statement_timestamp()) AS is_expired,
         GREATEST(1, CEIL(EXTRACT(EPOCH FROM (expires_at - statement_timestamp()))))::int AS delay_seconds
       FROM rider_offers
       WHERE order_id = $1 AND status = 'PENDING'
       FOR UPDATE`,
      [order.id],
    );
    const pendingOffer = pendingRes.rows[0];
    if (pendingOffer) {
      if (!pendingOffer.is_expired) {
        const nextGen = job.generation + 1;
        await client.query(
          `UPDATE dispatch_jobs
           SET run_at = (SELECT expires_at FROM rider_offers WHERE id = $2),
               generation = $3,
               updated_at = statement_timestamp()
           WHERE id = $1`,
          [job.id, pendingOffer.id, nextGen],
        );
        return {
          outcome: 'FUTURE_JOB',
          delaySeconds: pendingOffer.delay_seconds,
          generation: nextGen,
        };
      }

      await client.query(
        `UPDATE rider_offers SET status = 'EXPIRED', released_at = statement_timestamp() WHERE id = $1`,
        [pendingOffer.id],
      );
    }

    const restRes = await client.query<{ lng: number; lat: number }>(
      `SELECT ST_X(location::geometry) AS lng, ST_Y(location::geometry) AS lat
       FROM restaurants WHERE id = $1`,
      [order.restaurant_id],
    );
    const rest = restRes.rows[0]!;
    const newOrderBatchInput = options.batching?.enabled
      ? await getOrderBatchInput(client, order.id)
      : null;

    const pageSize = 50;
    const searchInRadius = async (searchRadiusMeters: number): Promise<DispatchOutcome | null> => {
      let tryExcludeHistory = true;
      for (let pass = 0; pass < 2; pass++) {
        let afterDistanceMeters: number | undefined;
        let afterRiderId: string | undefined;

        while (true) {
          const candidates = await findNearbyEligibleRiders(client, {
            lng: rest.lng,
            lat: rest.lat,
            radiusMeters: searchRadiusMeters,
            limit: pageSize,
            ...(afterDistanceMeters !== undefined && afterRiderId !== undefined
              ? { afterDistanceMeters, afterRiderId }
              : {}),
            ...(tryExcludeHistory ? { excludeOrderId: order.id } : {}),
          });

          if (candidates.length === 0) {
            break;
          }

          for (const candidate of candidates) {
            await client.query('SAVEPOINT sp_offer');
            try {
              // Serialize route compatibility decisions per rider across concurrent workers.
              await client.query(
                `SELECT pg_advisory_xact_lock(hashtext('rider_batch'), hashtext($1::text))`,
                [candidate.rider_id],
              );

              const riderStateRes = await client.query<{
                rider_active: boolean;
                actor_active: boolean;
                is_online: boolean;
                within_radius: boolean;
                lat: number;
                lng: number;
              }>(
                `SELECT
                   r.is_active AS rider_active,
                   a.is_active AS actor_active,
                   (rl.received_at > statement_timestamp() - interval '60 seconds') AS is_online,
                   ST_DWithin(
                     rl.location,
                     ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
                     $4
                   ) AS within_radius,
                   ST_Y(rl.location::geometry) AS lat,
                   ST_X(rl.location::geometry) AS lng
                 FROM riders r
                 INNER JOIN actors a ON a.id = r.actor_id
                 INNER JOIN rider_locations rl ON rl.rider_id = r.id
                 WHERE r.id = $1`,
                [candidate.rider_id, rest.lng, rest.lat, searchRadiusMeters],
              );
              const riderState = riderStateRes.rows[0];
              if (
                !riderState ||
                !riderState.rider_active ||
                !riderState.actor_active ||
                !riderState.is_online ||
                !riderState.within_radius
              ) {
                await client.query('ROLLBACK TO SAVEPOINT sp_offer');
                await client.query('RELEASE SAVEPOINT sp_offer');
                continue;
              }

              if (options.batching?.enabled && newOrderBatchInput) {
                const batchDecision = await evaluateRiderBatchCompatibility(client, {
                  riderId: candidate.rider_id,
                  riderLat: Number(riderState.lat),
                  riderLng: Number(riderState.lng),
                  newOrder: newOrderBatchInput,
                  config: options.batching,
                });

                if (!batchDecision.eligible) {
                  await client.query('ROLLBACK TO SAVEPOINT sp_offer');
                  await client.query('RELEASE SAVEPOINT sp_offer');
                  continue;
                }
              }

              const slotRes = await client.query<{ id: string }>(
                `SELECT rcs.id
                 FROM rider_capacity_slots rcs
                 WHERE rcs.rider_id = $1
                   AND NOT EXISTS (
                     SELECT 1 FROM rider_offers ro
                     WHERE ro.rider_id = rcs.rider_id
                       AND ro.slot_id = rcs.id
                       AND ro.status IN ('PENDING', 'ACCEPTED')
                   )
                 ORDER BY rcs.slot_number ASC
                 LIMIT 1
                 FOR UPDATE OF rcs SKIP LOCKED`,
                [candidate.rider_id],
              );
              const slot = slotRes.rows[0];
              if (!slot) {
                await client.query('RELEASE SAVEPOINT sp_offer');
                continue;
              }

              const offerRes = await client.query<{ id: string; expires_at: Date }>(
                `INSERT INTO rider_offers (order_id, rider_id, slot_id, status, round, created_at, expires_at)
                 VALUES (
                   $1, $2, $3, 'PENDING', $4,
                   statement_timestamp(),
                   statement_timestamp() + interval '30 seconds'
                 )
                 RETURNING id, expires_at`,
                [order.id, candidate.rider_id, slot.id, job.round],
              );
              await client.query('RELEASE SAVEPOINT sp_offer');

              const offer = offerRes.rows[0]!;
              const nextGen = job.generation + 1;
              await client.query(
                `UPDATE dispatch_jobs
                 SET run_at = (SELECT expires_at FROM rider_offers WHERE id = $2),
                     round = round + 1,
                     generation = $3,
                     updated_at = statement_timestamp()
                 WHERE id = $1`,
                [job.id, offer.id, nextGen],
              );

              return {
                outcome: 'OFFER_CREATED',
                offerId: offer.id,
                riderId: candidate.rider_id,
                orderId: order.id,
                nextGeneration: nextGen,
                delaySeconds: 30,
              };
            } catch (err) {
              await client.query('ROLLBACK TO SAVEPOINT sp_offer');
              await client.query('RELEASE SAVEPOINT sp_offer');
              const dbErr = err as DatabaseError;
              if (
                dbErr?.code === '23505' &&
                (dbErr.constraint === 'uq_rider_offers_live_slot' ||
                  dbErr.constraint === 'uq_rider_offers_live_order')
              ) {
                continue;
              }
              throw err;
            }
          }

          if (candidates.length < pageSize) {
            break;
          }
          const last = candidates[candidates.length - 1]!;
          afterDistanceMeters = Number(last.distance_meters);
          afterRiderId = last.rider_id;
        }
        tryExcludeHistory = false;
      }
      return null;
    };

    const baseOutcome = await searchInRadius(options.radiusMeters);
    if (baseOutcome) {
      return baseOutcome;
    }

    let backoffMs = getProgressiveBackoffMs(job.retry_count, options.retryBackoffMs);
    if (options.surge?.enabled) {
      const snapshot = await getDispatchPressureSnapshot(client, {
        lat: rest.lat,
        lng: rest.lng,
        radiusMeters: options.surge.zoneRadiusMeters,
        config: options.surge,
      });
      const surgeDecision = evaluateSurgePolicy(
        {
          waitingOrders: snapshot.waitingOrders,
          availableCapacitySlots: snapshot.availableCapacitySlots,
          baseRadiusMeters: options.radiusMeters,
        },
        options.surge,
      );

      logger.info(
        {
          event: 'dispatch_pressure_evaluated',
          job_id: job.id,
          generation: job.generation,
          pressure_level: surgeDecision.pressureLevel,
          waiting_orders: snapshot.waitingOrders,
          available_capacity_slots: snapshot.availableCapacitySlots,
          base_radius_meters: options.radiusMeters,
          effective_radius_meters: surgeDecision.effectiveRadiusMeters,
          expansion_used: surgeDecision.expansionUsed,
          decision_reason: surgeDecision.decisionReason,
        },
        'Evaluated local dispatch pressure',
      );

      if (
        surgeDecision.expansionUsed &&
        surgeDecision.effectiveRadiusMeters > options.radiusMeters
      ) {
        logger.info(
          {
            event: 'dispatch_radius_expanded',
            job_id: job.id,
            generation: job.generation,
            pressure_level: surgeDecision.pressureLevel,
            base_radius_meters: options.radiusMeters,
            effective_radius_meters: surgeDecision.effectiveRadiusMeters,
          },
          'Expanding dispatch search radius under surge',
        );
        const expandedOutcome = await searchInRadius(surgeDecision.effectiveRadiusMeters);
        if (expandedOutcome) {
          logger.info(
            {
              event: 'dispatch_surge_offer_created',
              job_id: job.id,
              pressure_level: surgeDecision.pressureLevel,
              effective_radius_meters: surgeDecision.effectiveRadiusMeters,
            },
            'Created offer via surge radius expansion',
          );
          return expandedOutcome;
        }
      }

      if (surgeDecision.retryCapMs !== null && snapshot.onlineRiders > 0) {
        backoffMs = Math.min(backoffMs, surgeDecision.retryCapMs);
      }
    }
    const nextGen = job.generation + 1;
    await client.query(
      `UPDATE dispatch_jobs
       SET run_at = statement_timestamp() + ($2 || ' milliseconds')::interval,
           retry_count = retry_count + 1,
           generation = $3,
           updated_at = statement_timestamp()
       WHERE id = $1`,
      [job.id, backoffMs, nextGen],
    );

    return {
      outcome: 'NO_RIDERS_AVAILABLE',
      nextGeneration: nextGen,
      delaySeconds: Math.max(1, Math.ceil(backoffMs / 1000)),
    };
  });
}

export async function processDueDispatchJobs(
  pool: Pool,
  options: DispatchOptions & { batchSize: number },
): Promise<DispatchOutcome[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id
     FROM dispatch_jobs
     WHERE status = 'PENDING' AND run_at <= statement_timestamp()
     ORDER BY run_at ASC
     LIMIT $1`,
    [options.batchSize],
  );

  const outcomes: DispatchOutcome[] = [];
  for (const row of rows) {
    outcomes.push(await processSingleDispatchJob(pool, row.id, options));
  }
  return outcomes;
}

export async function recoverOverdueDispatchJobs(
  pool: Pool,
  publisher: {
    publish(
      msg: { job_id: string; generation: number },
      opts?: { idempotencyKey?: string },
    ): Promise<void>;
  },
  batchSize = 20,
): Promise<number> {
  const { rows } = await pool.query<{ id: string; generation: number }>(
    `SELECT id, generation
     FROM dispatch_jobs
     WHERE status = 'PENDING' AND run_at <= statement_timestamp() - interval '5 seconds'
     ORDER BY run_at ASC
     LIMIT $1`,
    [batchSize],
  );

  const recoveryBucket = Math.floor(Date.now() / (15 * 60 * 1000));
  let recovered = 0;
  for (const row of rows) {
    try {
      await publisher.publish(
        { job_id: row.id, generation: row.generation },
        { idempotencyKey: `${row.id}:g${row.generation}:rec:${recoveryBucket}` },
      );
      recovered++;
    } catch {
      // Best-effort recovery; next pass will retry without starving later jobs.
    }
  }
  return recovered;
}
