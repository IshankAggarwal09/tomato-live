import { query, type Queryable } from '../../db/query.js';
import type { BatchOrderInput, PointId } from './batching.types.js';

export interface PointCoord {
  id: PointId;
  lat: number;
  lng: number;
}

/**
 * Computes pairwise PostGIS geography distances (in metres) for a bounded set of points
 * in a single database query.
 */
export async function computeDistanceMatrix(
  db: Queryable,
  points: PointCoord[],
): Promise<Map<string, number>> {
  const matrix = new Map<string, number>();
  if (points.length < 2) {
    return matrix;
  }

  const ids = points.map((p) => p.id);
  const lngs = points.map((p) => p.lng);
  const lats = points.map((p) => p.lat);

  const { rows } = await query<{ from_id: string; to_id: string; meters: number }>(
    db,
    `WITH pts AS (
       SELECT
         u.id,
         ST_SetSRID(ST_MakePoint(u.lng, u.lat), 4326)::geography AS geog
       FROM UNNEST($1::text[], $2::double precision[], $3::double precision[]) AS u(id, lng, lat)
     )
     SELECT
       a.id AS from_id,
       b.id AS to_id,
       ST_Distance(a.geog, b.geog) AS meters
     FROM pts a
     CROSS JOIN pts b
     WHERE a.id < b.id`,
    [ids, lngs, lats],
  );

  for (const row of rows) {
    const meters = Number(row.meters);
    matrix.set(`${row.from_id}:${row.to_id}`, meters);
    matrix.set(`${row.to_id}:${row.from_id}`, meters);
  }

  return matrix;
}

export async function getOrderBatchInput(
  db: Queryable,
  orderId: string,
): Promise<BatchOrderInput | null> {
  const { rows } = await query<{
    order_id: string;
    restaurant_id: string;
    pickup_lat: number;
    pickup_lng: number;
    delivery_lat: number;
    delivery_lng: number;
    status: string;
  }>(
    db,
    `SELECT
       o.id AS order_id,
       o.restaurant_id,
       ST_Y(rest.location::geometry) AS pickup_lat,
       ST_X(rest.location::geometry) AS pickup_lng,
       ST_Y(o.delivery_location::geometry) AS delivery_lat,
       ST_X(o.delivery_location::geometry) AS delivery_lng,
       o.status
     FROM orders o
     INNER JOIN restaurants rest ON rest.id = o.restaurant_id
     WHERE o.id = $1`,
    [orderId],
  );

  const row = rows[0];
  if (!row) {
    return null;
  }

  return {
    orderId: row.order_id,
    restaurantId: row.restaurant_id,
    pickupLat: Number(row.pickup_lat),
    pickupLng: Number(row.pickup_lng),
    deliveryLat: Number(row.delivery_lat),
    deliveryLng: Number(row.delivery_lng),
    isPickedUp: row.status === 'PICKED_UP',
  };
}

/**
 * Reads a rider's live reservations (both non-expired PENDING offers and active ACCEPTED orders)
 * for authoritative route compatibility checks.
 */
export async function getRiderLiveReservedOrders(
  db: Queryable,
  riderId: string,
): Promise<BatchOrderInput[]> {
  const { rows } = await query<{
    order_id: string;
    restaurant_id: string;
    pickup_lat: number;
    pickup_lng: number;
    delivery_lat: number;
    delivery_lng: number;
    status: string;
  }>(
    db,
    `SELECT
       o.id AS order_id,
       o.restaurant_id,
       ST_Y(rest.location::geometry) AS pickup_lat,
       ST_X(rest.location::geometry) AS pickup_lng,
       ST_Y(o.delivery_location::geometry) AS delivery_lat,
       ST_X(o.delivery_location::geometry) AS delivery_lng,
       o.status
     FROM rider_offers ro
     INNER JOIN orders o ON o.id = ro.order_id
     INNER JOIN restaurants rest ON rest.id = o.restaurant_id
     WHERE ro.rider_id = $1
       AND (
         (ro.status = 'PENDING' AND ro.expires_at > statement_timestamp())
         OR (ro.status = 'ACCEPTED' AND o.status IN ('READY', 'PICKED_UP'))
       )
     ORDER BY ro.created_at ASC, ro.id ASC`,
    [riderId],
  );

  return rows.map((row) => ({
    orderId: row.order_id,
    restaurantId: row.restaurant_id,
    pickupLat: Number(row.pickup_lat),
    pickupLng: Number(row.pickup_lng),
    deliveryLat: Number(row.delivery_lat),
    deliveryLng: Number(row.delivery_lng),
    isPickedUp: row.status === 'PICKED_UP',
  }));
}

/**
 * Reads only ACCEPTED active orders for a rider (never exposing PENDING customer destinations).
 */
export async function getRiderAcceptedOrders(
  db: Queryable,
  riderId: string,
): Promise<BatchOrderInput[]> {
  const { rows } = await query<{
    order_id: string;
    restaurant_id: string;
    pickup_lat: number;
    pickup_lng: number;
    delivery_lat: number;
    delivery_lng: number;
    status: string;
  }>(
    db,
    `SELECT
       o.id AS order_id,
       o.restaurant_id,
       ST_Y(rest.location::geometry) AS pickup_lat,
       ST_X(rest.location::geometry) AS pickup_lng,
       ST_Y(o.delivery_location::geometry) AS delivery_lat,
       ST_X(o.delivery_location::geometry) AS delivery_lng,
       o.status
     FROM rider_offers ro
     INNER JOIN orders o ON o.id = ro.order_id
     INNER JOIN restaurants rest ON rest.id = o.restaurant_id
     WHERE ro.rider_id = $1
       AND ro.status = 'ACCEPTED'
       AND o.status IN ('READY', 'PICKED_UP')
     ORDER BY ro.accepted_at ASC, ro.id ASC`,
    [riderId],
  );

  return rows.map((row) => ({
    orderId: row.order_id,
    restaurantId: row.restaurant_id,
    pickupLat: Number(row.pickup_lat),
    pickupLng: Number(row.pickup_lng),
    deliveryLat: Number(row.delivery_lat),
    deliveryLng: Number(row.delivery_lng),
    isPickedUp: row.status === 'PICKED_UP',
  }));
}
