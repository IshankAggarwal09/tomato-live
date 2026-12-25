import type { PoolClient } from 'pg';
import type {
  OrderItemResponse,
  OrderResponse,
  OrderStatus,
  PaymentStatus,
} from './orders.types.js';

export interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  total_minor: number;
  version: number;
  lat: number;
  lng: number;
  assigned_rider_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface MenuItemRow {
  id: string;
  sku: string;
  name: string;
  price_minor: number;
  is_available: boolean;
}

export async function acquireIdempotencyLock(
  client: PoolClient,
  customerId: string,
  idempotencyKey: string,
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
    customerId,
    idempotencyKey,
  ]);
}

export async function findIdempotencyRecord(
  client: PoolClient,
  customerId: string,
  idempotencyKey: string,
): Promise<{ request_hash: string; response_body: OrderResponse } | null> {
  const { rows } = await client.query<{ request_hash: string; response_body: OrderResponse }>(
    `SELECT request_hash, response_body
     FROM idempotency_records
     WHERE customer_id = $1 AND idempotency_key = $2`,
    [customerId, idempotencyKey],
  );
  return rows[0] ?? null;
}

export async function insertIdempotencyRecord(
  client: PoolClient,
  params: {
    customerId: string;
    idempotencyKey: string;
    requestHash: string;
    orderId: string;
    responseBody: OrderResponse;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO idempotency_records (customer_id, idempotency_key, request_hash, order_id, response_body)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      params.customerId,
      params.idempotencyKey,
      params.requestHash,
      params.orderId,
      JSON.stringify(params.responseBody),
    ],
  );
}

export async function findActiveRestaurant(
  client: PoolClient,
  restaurantId: string,
): Promise<{ id: string } | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT r.id
     FROM restaurants r
     INNER JOIN actors a ON a.id = r.actor_id
     WHERE r.id = $1 AND a.is_active = true`,
    [restaurantId],
  );
  return rows[0] ?? null;
}

export async function findMenuItemsForRestaurant(
  client: PoolClient,
  restaurantId: string,
  skus: string[],
  menuItemIds: string[],
): Promise<MenuItemRow[]> {
  const { rows } = await client.query<MenuItemRow>(
    `SELECT id, sku, name, price_minor, is_available
     FROM menu_items
     WHERE restaurant_id = $1
       AND (sku = ANY($2::text[]) OR id = ANY($3::uuid[]))`,
    [restaurantId, skus, menuItemIds],
  );
  return rows;
}

export async function insertOrder(
  client: PoolClient,
  params: {
    customerId: string;
    restaurantId: string;
    lat: number;
    lng: number;
    totalMinor: number;
  },
): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    `INSERT INTO orders (customer_id, restaurant_id, delivery_location, status, payment_status, total_minor, version)
     VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, 'PLACED', 'PENDING', $5, 1)
     RETURNING
       id, customer_id, restaurant_id, status, payment_status, total_minor, version,
       ST_Y(delivery_location::geometry) AS lat,
       ST_X(delivery_location::geometry) AS lng,
       NULL::uuid AS assigned_rider_id,
       created_at, updated_at`,
    [params.customerId, params.restaurantId, params.lng, params.lat, params.totalMinor],
  );
  return rows[0]!;
}

export async function insertOrderItems(
  client: PoolClient,
  orderId: string,
  items: OrderItemResponse[],
): Promise<void> {
  await client.query(
    `INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price_minor, item_name)
     SELECT $1, menu_item_id, quantity, unit_price_minor, item_name
     FROM UNNEST($2::uuid[], $3::integer[], $4::integer[], $5::text[])
       AS t(menu_item_id, quantity, unit_price_minor, item_name)`,
    [
      orderId,
      items.map((i) => i.menu_item_id),
      items.map((i) => i.quantity),
      items.map((i) => i.unit_price_minor),
      items.map((i) => i.item_name),
    ],
  );
}

export async function appendOrderEvent(
  client: PoolClient,
  params: {
    orderId: string;
    eventType: string;
    actorId: string | null;
    orderVersion: number;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO order_events (order_id, event_type, actor_id, order_version, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [
      params.orderId,
      params.eventType,
      params.actorId,
      params.orderVersion,
      JSON.stringify(params.payload),
    ],
  );
}

export async function findOrderById(
  client: PoolClient,
  orderId: string,
  forUpdate = false,
): Promise<OrderRow | null> {
  const lockClause = forUpdate ? 'FOR UPDATE OF o' : '';
  const { rows } = await client.query<OrderRow>(
    `SELECT
       o.id, o.customer_id, o.restaurant_id, o.status, o.payment_status, o.total_minor, o.version,
       ST_Y(o.delivery_location::geometry) AS lat,
       ST_X(o.delivery_location::geometry) AS lng,
       ro.rider_id AS assigned_rider_id,
       o.created_at, o.updated_at
     FROM orders o
     LEFT JOIN rider_offers ro
       ON ro.order_id = o.id AND ro.accepted_at IS NOT NULL
     WHERE o.id = $1
     ${lockClause}`,
    [orderId],
  );
  return rows[0] ?? null;
}

export async function findOrderItems(
  client: PoolClient,
  orderId: string,
): Promise<OrderItemResponse[]> {
  const { rows } = await client.query<OrderItemResponse>(
    `SELECT menu_item_id, item_name, quantity, unit_price_minor
     FROM order_items
     WHERE order_id = $1`,
    [orderId],
  );
  return rows;
}

export async function updateOrderStatus(
  client: PoolClient,
  orderId: string,
  newStatus: OrderStatus,
): Promise<OrderRow> {
  const { rows } = await client.query<OrderRow>(
    `UPDATE orders
     SET status = $2, version = version + 1, updated_at = now()
     WHERE id = $1
     RETURNING
       id, customer_id, restaurant_id, status, payment_status, total_minor, version,
       ST_Y(delivery_location::geometry) AS lat,
       ST_X(delivery_location::geometry) AS lng,
       NULL::uuid AS assigned_rider_id,
       created_at, updated_at`,
    [orderId, newStatus],
  );
  return rows[0]!;
}

export async function enqueueDispatchJob(
  client: PoolClient,
  orderId: string,
): Promise<{ id: string; generation: number }> {
  const { rows } = await client.query<{ id: string; generation: number }>(
    `INSERT INTO dispatch_jobs (order_id, status, generation)
     VALUES ($1, 'PENDING', 1)
     RETURNING id, generation`,
    [orderId],
  );
  return rows[0]!;
}

export async function completeAcceptedOfferOnDelivery(
  client: PoolClient,
  orderId: string,
): Promise<void> {
  await client.query(
    `UPDATE rider_offers
     SET status = 'COMPLETED', released_at = now()
     WHERE order_id = $1 AND status = 'ACCEPTED'`,
    [orderId],
  );
}
