import type { Pool } from 'pg';
import type { OrderStatus } from '../orders/orders.types.js';

export interface TrackingSnapshotRow {
  order_id: string;
  customer_id: string;
  status: OrderStatus;
  version: number;
  updated_at: Date;
  assigned_rider_id: string | null;
  rider_online: boolean;
  rider_lat: number | null;
  rider_lng: number | null;
  location_updated_at: Date | null;
  location_revision: number | null;
  rider_to_restaurant_meters: number | null;
  restaurant_to_delivery_meters: number | null;
  rider_to_delivery_meters: number | null;
}

export async function fetchTrackingSnapshot(
  pool: Pool,
  orderId: string,
): Promise<TrackingSnapshotRow | null> {
  const { rows } = await pool.query<TrackingSnapshotRow>(
    `SELECT
       o.id AS order_id,
       o.customer_id,
       o.status,
       o.version,
       o.updated_at,
       ro.rider_id AS assigned_rider_id,
       COALESCE(rl.received_at > statement_timestamp() - interval '60 seconds', false) AS rider_online,
       CASE WHEN rl.rider_id IS NOT NULL THEN ST_Y(rl.location::geometry) ELSE NULL END AS rider_lat,
       CASE WHEN rl.rider_id IS NOT NULL THEN ST_X(rl.location::geometry) ELSE NULL END AS rider_lng,
       rl.received_at AS location_updated_at,
       rl.revision::int AS location_revision,
       CASE
         WHEN rl.rider_id IS NOT NULL THEN ST_Distance(rl.location, rest.location)
         ELSE NULL
       END AS rider_to_restaurant_meters,
       ST_Distance(rest.location, o.delivery_location) AS restaurant_to_delivery_meters,
       CASE
         WHEN rl.rider_id IS NOT NULL THEN ST_Distance(rl.location, o.delivery_location)
         ELSE NULL
       END AS rider_to_delivery_meters
     FROM orders o
     INNER JOIN restaurants rest ON rest.id = o.restaurant_id
     LEFT JOIN rider_offers ro
       ON ro.order_id = o.id AND ro.accepted_at IS NOT NULL
     LEFT JOIN rider_locations rl
       ON rl.rider_id = ro.rider_id
     WHERE o.id = $1`,
    [orderId],
  );
  return rows[0] ?? null;
}

export interface OrderEventRow {
  event_type: string;
  order_version: number;
  payload: Record<string, unknown> | null;
  created_at: Date;
}

export async function fetchOrderEventsSinceVersion(
  pool: Pool,
  orderId: string,
  sinceVersion: number,
  maxVersion?: number,
): Promise<OrderEventRow[]> {
  const { rows } = await pool.query<OrderEventRow>(
    `SELECT event_type, order_version, payload, created_at
     FROM order_events
     WHERE order_id = $1
       AND order_version > $2
       AND ($3::int IS NULL OR order_version <= $3::int)
     ORDER BY order_version ASC`,
    [orderId, sinceVersion, maxVersion ?? null],
  );
  return rows;
}
