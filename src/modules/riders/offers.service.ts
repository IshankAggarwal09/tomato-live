import type { Pool } from 'pg';
import { withTransaction } from '../../db/transaction.js';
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

export async function acceptRiderOffer(
  pool: Pool,
  riderId: string,
  offerId: string,
): Promise<AcceptOfferResponse> {
  const result = await withTransaction<AcceptTxResult>(pool, async (client) => {
    const offerRes = await client.query<{
      id: string;
      order_id: string;
      rider_id: string;
      slot_id: string;
      status: string;
      expires_at: Date;
    }>(
      `SELECT id, order_id, rider_id, slot_id, status, expires_at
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

    const orderRes = await client.query<{
      id: string;
      status: string;
      payment_status: string;
      version: number;
    }>(
      `SELECT id, status, payment_status, version
       FROM orders
       WHERE id = $1
       FOR UPDATE`,
      [offer.order_id],
    );
    const order = orderRes.rows[0];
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

    const clockRes = await client.query<{ now_ts: Date }>(`SELECT clock_timestamp() AS now_ts`);
    const nowTs = clockRes.rows[0]!.now_ts;

    if (nowTs >= offer.expires_at) {
      await client.query(
        `UPDATE rider_offers
         SET status = 'EXPIRED', released_at = $2
         WHERE id = $1`,
        [offer.id, nowTs],
      );
      return {
        ok: false,
        code: 'OFFER_EXPIRED',
        message: 'Offer has expired.',
      };
    }

    await client.query(
      `UPDATE rider_offers
       SET status = 'ACCEPTED', accepted_at = $2
       WHERE id = $1`,
      [offer.id, nowTs],
    );

    await client.query(
      `UPDATE dispatch_jobs
       SET status = 'COMPLETED', updated_at = $2
       WHERE order_id = $1 AND status IN ('PENDING', 'RUNNING')`,
      [order.id, nowTs],
    );

    const updatedOrder = await client.query<{ version: number }>(
      `UPDATE orders
       SET version = version + 1, updated_at = $2
       WHERE id = $1
       RETURNING version`,
      [order.id, nowTs],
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
