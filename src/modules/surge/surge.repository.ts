import { query, type Queryable } from '../../db/query.js';
import { classifyPressure } from './surge.policy.js';
import type { DispatchPressureSnapshot, SurgeConfig } from './surge.types.js';

export async function getDispatchPressureSnapshot(
  db: Queryable,
  input: {
    lat: number;
    lng: number;
    radiusMeters: number;
    config: SurgeConfig;
  },
): Promise<DispatchPressureSnapshot> {
  const demandRes = await query<{
    waiting_orders: string;
    oldest_waiting_seconds: string;
  }>(
    db,
    `SELECT
       COUNT(DISTINCT o.id)::text AS waiting_orders,
       COALESCE(
         MAX(EXTRACT(EPOCH FROM (statement_timestamp() - o.updated_at))),
         0
       )::int::text AS oldest_waiting_seconds
     FROM orders o
     INNER JOIN restaurants rest ON rest.id = o.restaurant_id
     WHERE o.status = 'READY'
       AND o.payment_status = 'SUCCEEDED'
       AND ST_DWithin(
         rest.location,
         ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
         $3
       )
       AND NOT EXISTS (
         SELECT 1
         FROM rider_offers ro
         WHERE ro.order_id = o.id
           AND (
             ro.status = 'ACCEPTED'
             OR (ro.status = 'PENDING' AND ro.expires_at > statement_timestamp())
           )
       )`,
    [input.lng, input.lat, input.radiusMeters],
  );

  const supplyRes = await query<{
    online_riders: string;
    available_riders: string;
    total_capacity_slots: string;
    available_capacity_slots: string;
    pending_reservations: string;
    accepted_assignments: string;
  }>(
    db,
    `WITH zone_riders AS (
       SELECT r.id AS rider_id
       FROM riders r
       INNER JOIN actors a ON a.id = r.actor_id
       INNER JOIN rider_locations rl ON rl.rider_id = r.id
       WHERE r.is_active = true
         AND a.is_active = true
         AND rl.received_at > statement_timestamp() - interval '60 seconds'
         AND ST_DWithin(
           rl.location,
           ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
           $3
         )
     ),
     slot_states AS (
       SELECT
         zr.rider_id,
         rcs.id AS slot_id,
         EXISTS (
           SELECT 1 FROM rider_offers ro
           WHERE ro.rider_id = zr.rider_id
             AND ro.slot_id = rcs.id
             AND ro.status = 'PENDING'
         ) AS has_pending,
         EXISTS (
           SELECT 1 FROM rider_offers ro
           WHERE ro.rider_id = zr.rider_id
             AND ro.slot_id = rcs.id
             AND ro.status = 'ACCEPTED'
         ) AS has_accepted
       FROM zone_riders zr
       INNER JOIN rider_capacity_slots rcs ON rcs.rider_id = zr.rider_id
     )
     SELECT
       (SELECT COUNT(*)::text FROM zone_riders) AS online_riders,
       COUNT(DISTINCT CASE WHEN NOT has_pending AND NOT has_accepted THEN rider_id END)::text AS available_riders,
       COUNT(slot_id)::text AS total_capacity_slots,
       COUNT(CASE WHEN NOT has_pending AND NOT has_accepted THEN slot_id END)::text AS available_capacity_slots,
       COUNT(CASE WHEN has_pending THEN slot_id END)::text AS pending_reservations,
       COUNT(CASE WHEN has_accepted THEN slot_id END)::text AS accepted_assignments
     FROM slot_states`,
    [input.lng, input.lat, input.radiusMeters],
  );

  const d = demandRes.rows[0]!;
  const s = supplyRes.rows[0]!;
  const waitingOrders = Number(d.waiting_orders);
  const availableCapacitySlots = Number(s.available_capacity_slots);
  const { pressureLevel, pressureRatio } = classifyPressure(
    waitingOrders,
    availableCapacitySlots,
    input.config,
  );

  return {
    waitingOrders,
    onlineRiders: Number(s.online_riders),
    availableRiders: Number(s.available_riders),
    totalCapacitySlots: Number(s.total_capacity_slots),
    availableCapacitySlots,
    pendingReservations: Number(s.pending_reservations),
    acceptedAssignments: Number(s.accepted_assignments),
    oldestWaitingSeconds: Number(d.oldest_waiting_seconds),
    pressureRatio,
    pressureLevel,
    calculatedAt: new Date().toISOString(),
  };
}
