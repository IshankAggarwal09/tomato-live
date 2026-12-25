import type { DatabaseError, Pool } from 'pg';
import { findNearbyEligibleRiders } from '../../db/queries/nearbyRiders.js';
import { withTransaction } from '../../db/transaction.js';

export interface DispatchOptions {
  radiusMeters: number;
  retryBackoffMs: number;
}

export type DispatchOutcome =
  | { outcome: 'SKIPPED' }
  | { outcome: 'CANCELLED' }
  | { outcome: 'ALREADY_ASSIGNED' }
  | { outcome: 'WAITING_FOR_EXPIRY' }
  | { outcome: 'OFFER_CREATED'; offerId: string; riderId: string; orderId: string }
  | { outcome: 'NO_RIDERS_AVAILABLE' };

export async function processSingleDispatchJob(
  pool: Pool,
  jobId: string,
  options: DispatchOptions,
): Promise<DispatchOutcome> {
  return withTransaction(pool, async (client) => {
    const jobRes = await client.query<{ id: string; order_id: string; round: number }>(
      `SELECT id, order_id, round
       FROM dispatch_jobs
       WHERE id = $1 AND status = 'PENDING' AND run_at <= statement_timestamp()
       FOR UPDATE SKIP LOCKED`,
      [jobId],
    );
    const job = jobRes.rows[0];
    if (!job) {
      return { outcome: 'SKIPPED' };
    }

    const orderRes = await client.query<{
      id: string;
      status: string;
      payment_status: string;
      restaurant_id: string;
    }>(
      `SELECT id, status, payment_status, restaurant_id
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [job.order_id],
    );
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

    const pendingRes = await client.query<{ id: string; is_expired: boolean; expires_at: Date }>(
      `SELECT id, (expires_at <= statement_timestamp()) AS is_expired, expires_at
       FROM rider_offers
       WHERE order_id = $1 AND status = 'PENDING'
       FOR UPDATE`,
      [order.id],
    );
    const pendingOffer = pendingRes.rows[0];
    if (pendingOffer) {
      if (!pendingOffer.is_expired) {
        await client.query(
          `UPDATE dispatch_jobs SET run_at = $2, updated_at = statement_timestamp() WHERE id = $1`,
          [job.id, pendingOffer.expires_at],
        );
        return { outcome: 'WAITING_FOR_EXPIRY' };
      }

      await client.query(
        `UPDATE rider_offers
         SET status = 'EXPIRED', released_at = statement_timestamp()
         WHERE id = $1`,
        [pendingOffer.id],
      );
    }

    const restRes = await client.query<{ lng: number; lat: number }>(
      `SELECT ST_X(location::geometry) AS lng, ST_Y(location::geometry) AS lat
       FROM restaurants
       WHERE id = $1`,
      [order.restaurant_id],
    );
    const rest = restRes.rows[0]!;

    let candidates = await findNearbyEligibleRiders(client, {
      lng: rest.lng,
      lat: rest.lat,
      radiusMeters: options.radiusMeters,
      limit: 25,
      excludeOrderId: order.id,
    });

    if (candidates.length === 0) {
      candidates = await findNearbyEligibleRiders(client, {
        lng: rest.lng,
        lat: rest.lat,
        radiusMeters: options.radiusMeters,
        limit: 25,
      });
    }

    for (const candidate of candidates) {
      await client.query('SAVEPOINT sp_offer');
      try {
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
          await client.query('ROLLBACK TO SAVEPOINT sp_offer');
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
        await client.query(
          `UPDATE dispatch_jobs
           SET run_at = $2, round = round + 1, updated_at = statement_timestamp()
           WHERE id = $1`,
          [job.id, offer.expires_at],
        );

        return {
          outcome: 'OFFER_CREATED',
          offerId: offer.id,
          riderId: candidate.rider_id,
          orderId: order.id,
        };
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT sp_offer');
        const dbErr = err as DatabaseError;
        if (dbErr?.code === '23505') {
          continue;
        }
        throw err;
      }
    }

    await client.query(
      `UPDATE dispatch_jobs
       SET run_at = statement_timestamp() + ($2 || ' milliseconds')::interval,
           retry_count = retry_count + 1,
           updated_at = statement_timestamp()
       WHERE id = $1`,
      [job.id, options.retryBackoffMs],
    );
    return { outcome: 'NO_RIDERS_AVAILABLE' };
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
