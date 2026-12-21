import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { EvalActorsInput } from './eval.validation.js';

const NON_LOGINABLE_HASH = '!EVAL_TOKEN_ONLY!';

export interface CreatedRiderRecord {
  id: string;
  actorId: string;
  capacity: number;
}

export interface CreatedRestaurantRecord {
  id: string;
  actorId: string;
}

export interface CreatedCustomerRecord {
  id: string;
}

export interface CreatedEvalFixtures {
  riders: CreatedRiderRecord[];
  restaurants: CreatedRestaurantRecord[];
  customers: CreatedCustomerRecord[];
}

function jitterCoordinate(
  baseLng: number,
  baseLat: number,
  index: number,
): { lng: number; lat: number } {
  // Deterministic ~0-450m offset around `near` using golden-angle spiral
  const angle = index * 2.399963229728653;
  const radiusDeg = 0.0004 + (index % 10) * 0.00035;
  const lat = Math.max(-89.9, Math.min(89.9, baseLat + Math.sin(angle) * radiusDeg));
  const lng = Math.max(-179.9, Math.min(179.9, baseLng + Math.cos(angle) * radiusDeg));
  return { lng, lat };
}

export async function insertEvalFixtures(
  client: PoolClient,
  input: EvalActorsInput,
): Promise<CreatedEvalFixtures> {
  const batchId = randomUUID().slice(0, 8);
  const actorIds: string[] = [];
  const actorRoles: string[] = [];
  const actorEmails: string[] = [];
  const actorHashes: string[] = [];

  const riderActorIds: string[] = [];
  const restaurantActorIds: string[] = [];
  const customerActorIds: string[] = [];

  for (let i = 0; i < input.riders; i++) {
    const id = randomUUID();
    riderActorIds.push(id);
    actorIds.push(id);
    actorRoles.push('RIDER');
    actorEmails.push(`eval-rider-${batchId}-${i}-${id.slice(0, 6)}@eval.local`);
    actorHashes.push(NON_LOGINABLE_HASH);
  }

  for (let i = 0; i < input.restaurants; i++) {
    const id = randomUUID();
    restaurantActorIds.push(id);
    actorIds.push(id);
    actorRoles.push('RESTAURANT');
    actorEmails.push(`eval-rest-${batchId}-${i}-${id.slice(0, 6)}@eval.local`);
    actorHashes.push(NON_LOGINABLE_HASH);
  }

  for (let i = 0; i < input.customers; i++) {
    const id = randomUUID();
    customerActorIds.push(id);
    actorIds.push(id);
    actorRoles.push('CUSTOMER');
    actorEmails.push(`eval-cust-${batchId}-${i}-${id.slice(0, 6)}@eval.local`);
    actorHashes.push(NON_LOGINABLE_HASH);
  }

  if (actorIds.length > 0) {
    await client.query(
      `INSERT INTO actors (id, role, email, password_hash)
       SELECT * FROM UNNEST($1::uuid[], $2::text[], $3::text[], $4::text[])`,
      [actorIds, actorRoles, actorEmails, actorHashes],
    );
  }

  const riders: CreatedRiderRecord[] = [];
  if (riderActorIds.length > 0) {
    const riderIds = riderActorIds.map(() => randomUUID());
    const lngs: number[] = [];
    const lats: number[] = [];
    for (let i = 0; i < riderIds.length; i++) {
      const coords = jitterCoordinate(input.near.lng, input.near.lat, i);
      lngs.push(coords.lng);
      lats.push(coords.lat);
      riders.push({ id: riderIds[i]!, actorId: riderActorIds[i]!, capacity: input.rider_capacity });
    }

    await client.query(
      `INSERT INTO riders (id, actor_id)
       SELECT * FROM UNNEST($1::uuid[], $2::uuid[])`,
      [riderIds, riderActorIds],
    );

    await client.query(
      `INSERT INTO rider_capacity_slots (rider_id, slot_number)
       SELECT r_id, s_num
       FROM UNNEST($1::uuid[]) AS r_id
       CROSS JOIN generate_series(1, $2::integer) AS s_num`,
      [riderIds, input.rider_capacity],
    );

    await client.query(
      `INSERT INTO rider_locations (rider_id, location, received_at)
       SELECT r_id, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography, now()
       FROM UNNEST($1::uuid[], $2::double precision[], $3::double precision[]) AS t(r_id, lng, lat)`,
      [riderIds, lngs, lats],
    );
  }

  const restaurants: CreatedRestaurantRecord[] = [];
  if (restaurantActorIds.length > 0) {
    const restaurantIds = restaurantActorIds.map(() => randomUUID());
    const names = restaurantIds.map((_, i) => `Eval Kitchen ${batchId}-${i + 1}`);
    const lngs: number[] = [];
    const lats: number[] = [];
    for (let i = 0; i < restaurantIds.length; i++) {
      const coords = jitterCoordinate(input.near.lng, input.near.lat, i + 1000);
      lngs.push(coords.lng);
      lats.push(coords.lat);
      restaurants.push({ id: restaurantIds[i]!, actorId: restaurantActorIds[i]! });
    }

    await client.query(
      `INSERT INTO restaurants (id, actor_id, name, location)
       SELECT id, a_id, name, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography
       FROM UNNEST($1::uuid[], $2::uuid[], $3::text[], $4::double precision[], $5::double precision[])
         AS t(id, a_id, name, lng, lat)`,
      [restaurantIds, restaurantActorIds, names, lngs, lats],
    );

    await client.query(
      `INSERT INTO menu_items (restaurant_id, sku, name, price_minor)
       SELECT r_id, item.sku, item.name, item.price
       FROM UNNEST($1::uuid[]) AS r_id
       CROSS JOIN (
         VALUES ('ITEM-1', 'Signature Bowl', 15000), ('ITEM-2', 'Masala Chai', 5000)
       ) AS item(sku, name, price)`,
      [restaurantIds],
    );
  }

  return {
    riders,
    restaurants,
    customers: customerActorIds.map((id) => ({ id })),
  };
}
