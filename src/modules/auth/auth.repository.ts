import type { Pool } from 'pg';
import type { ActorRole, AuthContext } from './auth.types.js';

interface ActorAuthRow {
  actor_id: string;
  role: ActorRole;
  is_active: boolean;
  rider_id: string | null;
  restaurant_id: string | null;
  capacity: string | null;
}

export async function findActorAuthContext(
  pool: Pool,
  actorId: string,
): Promise<(AuthContext & { isActive: boolean }) | null> {
  const sql = `
    SELECT
      a.id AS actor_id,
      a.role,
      a.is_active,
      r.id AS rider_id,
      rest.id AS restaurant_id,
      (SELECT count(*) FROM rider_capacity_slots rcs WHERE rcs.rider_id = r.id) AS capacity
    FROM actors a
    LEFT JOIN riders r ON r.actor_id = a.id AND r.is_active = true
    LEFT JOIN restaurants rest ON rest.actor_id = a.id
    WHERE a.id = $1
  `;

  const { rows } = await pool.query<ActorAuthRow>(sql, [actorId]);
  const row = rows[0];
  if (!row) {
    return null;
  }

  return {
    actorId: row.actor_id,
    role: row.role,
    isActive: row.is_active,
    riderId: row.rider_id ?? undefined,
    restaurantId: row.restaurant_id ?? undefined,
    capacity: row.rider_id && row.capacity !== null ? Number(row.capacity) : undefined,
  };
}
