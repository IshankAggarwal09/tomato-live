import type { Pool } from 'pg';
import type { UpdateLocationInput } from './riders.validation.js';

export interface RiderLocationResponse {
  rider_id: string;
  location: {
    lat: number;
    lng: number;
  };
  received_at: string;
  online: boolean;
}

interface UpsertLocationRow {
  rider_id: string;
  lat: number;
  lng: number;
  received_at: Date;
  online: boolean;
}

export async function upsertRiderLocation(
  pool: Pool,
  riderId: string,
  input: UpdateLocationInput,
): Promise<RiderLocationResponse> {
  const { rows } = await pool.query<UpsertLocationRow>(
    `INSERT INTO rider_locations (rider_id, location, received_at, revision)
     VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, statement_timestamp(), 1)
     ON CONFLICT (rider_id) DO UPDATE
       SET location = EXCLUDED.location,
           received_at = statement_timestamp(),
           revision = rider_locations.revision + 1
     RETURNING
       rider_id,
       ST_Y(location::geometry) AS lat,
       ST_X(location::geometry) AS lng,
       received_at,
       (received_at > statement_timestamp() - interval '60 seconds') AS online`,
    [riderId, input.lng, input.lat],
  );

  const row = rows[0]!;
  return {
    rider_id: row.rider_id,
    location: {
      lat: row.lat,
      lng: row.lng,
    },
    received_at: row.received_at.toISOString(),
    online: row.online,
  };
}
