import type { Pool } from 'pg';
import type { OrderStatus } from '../orders/orders.types.js';

export interface SupportOrderAuth {
  order_id: string;
  customer_id: string;
}

export interface SupportOrderRecord {
  order_id: string;
  customer_id: string;
  status: OrderStatus;
  payment_status: string;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  accepted_at: Date | null;
  ready_at: Date | null;
  assigned_at: Date | null;
  picked_up_at: Date | null;
  assigned_rider_id: string | null;
  rider_online: boolean;
  expired_offers_count: number;
  db_now: Date;
}

export async function fetchOrderAuthorization(
  pool: Pool,
  orderId: string,
): Promise<SupportOrderAuth | null> {
  const { rows } = await pool.query<SupportOrderAuth>(
    `SELECT id AS order_id, customer_id FROM orders WHERE id = $1`,
    [orderId],
  );
  return rows[0] ?? null;
}

export async function fetchSupportOrderRecord(
  pool: Pool,
  orderId: string,
): Promise<SupportOrderRecord | null> {
  const { rows } = await pool.query<SupportOrderRecord>(
    `SELECT
       o.id AS order_id,
       o.customer_id,
       o.status,
       o.payment_status,
       o.created_at,
       o.updated_at,
       (SELECT MIN(ev.created_at) FROM order_events ev WHERE ev.order_id = o.id AND ev.event_type = 'PAYMENT_SUCCEEDED') AS paid_at,
       (SELECT MIN(ev.created_at) FROM order_events ev WHERE ev.order_id = o.id AND ev.event_type = 'ORDER_ACCEPTED') AS accepted_at,
       (SELECT MIN(ev.created_at) FROM order_events ev WHERE ev.order_id = o.id AND ev.event_type = 'ORDER_READY') AS ready_at,
       ro.accepted_at AS assigned_at,
       (SELECT MIN(ev.created_at) FROM order_events ev WHERE ev.order_id = o.id AND ev.event_type = 'ORDER_PICKED_UP') AS picked_up_at,
       ro.rider_id AS assigned_rider_id,
       COALESCE(rl.received_at > statement_timestamp() - interval '60 seconds', false) AS rider_online,
       (SELECT COUNT(*)::int FROM rider_offers exp WHERE exp.order_id = o.id AND exp.status = 'EXPIRED') AS expired_offers_count,
       statement_timestamp() AS db_now
     FROM orders o
     LEFT JOIN rider_offers ro ON ro.order_id = o.id AND ro.accepted_at IS NOT NULL
     LEFT JOIN rider_locations rl ON rl.rider_id = ro.rider_id
     WHERE o.id = $1`,
    [orderId],
  );
  return rows[0] ?? null;
}

export async function fetchSupportOrderTimeline(
  pool: Pool,
  orderId: string,
): Promise<
  Array<{
    event_type: string;
    order_version: number;
    created_at: Date;
    payload: Record<string, unknown> | null;
  }>
> {
  const { rows } = await pool.query<{
    event_type: string;
    order_version: number;
    created_at: Date;
    payload: Record<string, unknown> | null;
  }>(
    `SELECT event_type, order_version, created_at, payload
     FROM order_events
     WHERE order_id = $1
     ORDER BY order_version ASC`,
    [orderId],
  );
  return rows;
}
