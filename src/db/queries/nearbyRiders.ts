import { query, type Queryable } from '../query.js';

export interface NearbyRiderCandidate {
  rider_id: string;
  slot_id: string;
  distance_meters: number;
}

export interface FindNearbyRidersInput {
  lng: number;
  lat: number;
  radiusMeters: number;
  limit?: number;
  offset?: number;
  afterDistanceMeters?: number;
  afterRiderId?: string;
  asOf?: Date;
  excludeOrderId?: string;
}

/**
 * Finds nearest active, online riders with at least one unoccupied capacity slot.
 * Uses PostGIS geography(Point, 4326) with longitude first, latitude second.
 */
export async function findNearbyEligibleRiders(
  db: Queryable,
  input: FindNearbyRidersInput,
): Promise<NearbyRiderCandidate[]> {
  const limit = input.limit ?? 10;
  const offset = input.offset ?? 0;
  const params: unknown[] = [input.lng, input.lat, input.radiusMeters, limit, offset];

  let refTimeExpr = 'statement_timestamp()';
  if (input.asOf) {
    params.push(input.asOf);
    refTimeExpr = `$${params.length}::timestamptz`;
  }

  let excludeClause = '';
  if (input.excludeOrderId) {
    params.push(input.excludeOrderId);
    excludeClause = `
      AND NOT EXISTS (
        SELECT 1
        FROM rider_offers ro_hist
        WHERE ro_hist.order_id = $${params.length}::uuid
          AND ro_hist.rider_id = r.id
          AND ro_hist.status IN ('EXPIRED', 'REJECTED')
      )`;
  }

  let keysetClause = '';
  if (input.afterDistanceMeters !== undefined && input.afterRiderId !== undefined) {
    params.push(input.afterDistanceMeters, input.afterRiderId);
    const distIdx = params.length - 1;
    const idIdx = params.length;
    keysetClause = `
      AND (
        ST_Distance(rl.location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) > $${distIdx}::double precision
        OR (
          ST_Distance(rl.location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) = $${distIdx}::double precision
          AND r.id > $${idIdx}::uuid
        )
      )`;
  }

  const sql = `
    SELECT
      r.id AS rider_id,
      MIN(rcs.id::text)::uuid AS slot_id,
      ST_Distance(
        rl.location,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
      ) AS distance_meters
    FROM riders r
    INNER JOIN actors a ON a.id = r.actor_id
    INNER JOIN rider_locations rl ON rl.rider_id = r.id
    INNER JOIN rider_capacity_slots rcs ON rcs.rider_id = r.id
    WHERE r.is_active = true
      AND a.is_active = true
      AND rl.received_at > ${refTimeExpr} - interval '60 seconds'
      AND ST_DWithin(
        rl.location,
        ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
        $3
      )
      ${keysetClause}
      AND NOT EXISTS (
        SELECT 1
        FROM rider_offers ro
        WHERE ro.rider_id = rcs.rider_id
          AND ro.slot_id = rcs.id
          AND ro.status IN ('PENDING', 'ACCEPTED')
      )
      ${excludeClause}
    GROUP BY r.id, rl.location
    ORDER BY distance_meters ASC, r.id ASC
    LIMIT $4 OFFSET $5
  `;

  const result = await query<NearbyRiderCandidate>(db, sql, params);
  return result.rows;
}
