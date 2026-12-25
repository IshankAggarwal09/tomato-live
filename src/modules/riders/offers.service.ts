import type { Pool } from 'pg';
import { withDeadlockRetry } from '../../db/transaction.js';
import { ConflictError, NotFoundError } from '../../lib/errors.js';
import { appendOrderEvent } from '../orders/orders.repository.js';

export interface RiderOfferItem {
  offer_id: string;
  order_id: string;
}

export interface AcceptOfferResponse {
  offer_id: string;
  order_id: string;
  rider_id: string;
  status: 'ACCEPTED';
}

export async function listPendingRiderOffers(
  pool: Pool,
  riderId: string,
): Promise<RiderOfferItem[]> {
  const { rows } = await pool.query<RiderOfferItem>(
    `SELECT ro.id AS offer_id, ro.order_id
     FROM rider_offers ro
     INNER JOIN orders o ON o.id = ro.order_id
     WHERE ro.rider_id = $1
       AND ro.status = 'PENDING'
       AND ro.expires_at > statement_timestamp()
       AND o.status = 'READY'
       AND o.payment_status = 'SUCCEEDED'
     ORDER BY ro.created_at ASC, ro.id ASC`,
    [riderId],
  );
  return rows;
}

type AcceptTxResult =
  { ok: true; data: AcceptOfferResponse } | { ok: false; code: string; message: string };

/**
 * Accepts a pending rider offer using canonical lock ordering:
 * 1. dispatch_jobs -> 2. orders -> 3. rider_offers
 */
export async function acceptRiderOffer(
  pool: Pool,
  riderId: string,
  offerId: string,
): Promise<AcceptOfferResponse> {
  // Preliminary non-locking lookup to discover order_id for canonical lock ordering.
  const prelim = await pool.query<{ order_id: string }>(
    `SELECT order_id FROM rider_offers WHERE id = $1 AND rider_id = $2`,
    [offerId, riderId],
  );
  const prelimOrderId = prelim.rows[0]?.order_id;
  if (!prelimOrderId) {
    throw new NotFoundError('Offer not found.');
  }

  const result = await withDeadlockRetry<AcceptTxResult>(pool, async (client) => {
    // 1. Lock dispatch_jobs
    await client.query(
      `SELECT id FROM dispatch_jobs WHERE order_id = $1 AND status IN ('PENDING', 'RUNNING') FOR UPDATE`,
      [prelimOrderId],
    );

    // 2. Lock orders
    const orderRes = await client.query<{
      id: string;
      status: string;
      payment_status: string;
      version: number;
    }>(`SELECT id, status, payment_status, version FROM orders WHERE id = $1 FOR UPDATE`, [
      prelimOrderId,
    ]);
    const order = orderRes.rows[0];

    // 3. Lock rider_offers
    const offerRes = await client.query<{
      id: string;
      order_id: string;
      rider_id: string;
      status: string;
      now_ts: Date;
      is_expired: boolean;
    }>(
      `SELECT
         id, order_id, rider_id, status,
         clock_timestamp() AS now_ts,
         (clock_timestamp() >= expires_at) AS is_expired
       FROM rider_offers
       WHERE id = $1 AND rider_id = $2
       FOR UPDATE`,
      [offerId, riderId],
    );
    const offer = offerRes.rows[0];
    if (!offer) {
      throw new NotFoundError('Offer not found.');
    }

    if (offer.status === 'ACCEPTED') {
      return {
        ok: true,
        data: {
          offer_id: offer.id,
          order_id: offer.order_id,
          rider_id: offer.rider_id,
          status: 'ACCEPTED',
        },
      };
    }

    if (!order || order.status !== 'READY' || order.payment_status !== 'SUCCEEDED') {
      return {
        ok: false,
        code: 'ORDER_NOT_DISPATCHABLE',
        message: 'Order is no longer available for dispatch.',
      };
    }

    if (offer.status !== 'PENDING') {
      return {
        ok: false,
        code: 'OFFER_NOT_PENDING',
        message: `Offer cannot be accepted in ${offer.status} status.`,
      };
    }

    // Single authoritative clock_timestamp() for both expiration check and persistence.
    const decisionRes = await client.query<{ status: string }>(
      `WITH clk AS (SELECT clock_timestamp() AS ts)
       UPDATE rider_offers
       SET status = CASE WHEN (SELECT ts FROM clk) < expires_at THEN 'ACCEPTED' ELSE 'EXPIRED' END,
           accepted_at = CASE WHEN (SELECT ts FROM clk) < expires_at THEN (SELECT ts FROM clk) ELSE NULL END,
           released_at = CASE WHEN (SELECT ts FROM clk) < expires_at THEN NULL ELSE (SELECT ts FROM clk) END
       WHERE id = $1 AND status = 'PENDING'
       RETURNING status`,
      [offer.id],
    );

    if (decisionRes.rows[0]?.status !== 'ACCEPTED') {
      return {
        ok: false,
        code: 'OFFER_EXPIRED',
        message: 'Offer has expired.',
      };
    }

    await client.query(
      `UPDATE dispatch_jobs
       SET status = 'COMPLETED', updated_at = statement_timestamp()
       WHERE order_id = $1 AND status IN ('PENDING', 'RUNNING')`,
      [order.id],
    );

    const updatedOrder = await client.query<{ version: number }>(
      `UPDATE orders SET version = version + 1, updated_at = statement_timestamp() WHERE id = $1 RETURNING version`,
      [order.id],
    );

    await appendOrderEvent(client, {
      orderId: order.id,
      eventType: 'RIDER_ASSIGNED',
      actorId: null,
      orderVersion: updatedOrder.rows[0]!.version,
      payload: { rider_id: riderId, offer_id: offer.id },
    });

    return {
      ok: true,
      data: {
        offer_id: offer.id,
        order_id: order.id,
        rider_id: offer.rider_id,
        status: 'ACCEPTED',
      },
    };
  });

  if (!result.ok) {
    throw new ConflictError(result.code, result.message);
  }
  return result.data;
}
