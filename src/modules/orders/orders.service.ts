import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  createDefaultQueuePublisher,
  type DispatchQueuePublisher,
  publishDispatchMessageSafely,
} from '../dispatch/dispatch.queue.js';
import { validateOrderTransition } from './orderStateMachine.js';
import {
  acquireIdempotencyLock,
  appendOrderEvent,
  completeAcceptedOfferOnDelivery,
  enqueueDispatchJob,
  findActiveRestaurant,
  findIdempotencyRecord,
  findMenuItemsForRestaurant,
  findOrderById,
  findOrderItems,
  insertIdempotencyRecord,
  insertOrder,
  insertOrderItems,
  type OrderRow,
  updateOrderStatus,
} from './orders.repository.js';
import type { OrderItemResponse, OrderResponse } from './orders.types.js';
import type { CreateOrderInput, UpdateOrderStatusInput } from './orders.validation.js';

function canonicalRequestHash(input: CreateOrderInput): string {
  const normalized = {
    restaurant_id: input.restaurant_id,
    items: input.items.map((item) => ({
      sku: item.sku ?? null,
      menu_item_id: item.menu_item_id ?? null,
      quantity: item.quantity,
    })),
    delivery_location: {
      lat: input.delivery_location.lat,
      lng: input.delivery_location.lng,
    },
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function mapOrderResponse(
  row: OrderRow,
  items: OrderItemResponse[],
  assignedRiderId?: string | null,
): OrderResponse {
  const res: OrderResponse = {
    id: row.id,
    status: row.status,
    payment_status: row.payment_status,
    total: row.total_minor,
    currency: 'INR',
    restaurant_id: row.restaurant_id,
    items,
    delivery_location: {
      lat: row.lat,
      lng: row.lng,
    },
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
  const riderId = assignedRiderId ?? row.assigned_rider_id;
  if (riderId) {
    res.assigned_rider_id = riderId;
  }
  return res;
}

export async function createOrder(
  pool: Pool,
  customerId: string,
  idempotencyKey: string,
  input: CreateOrderInput,
): Promise<{ order: OrderResponse; replayed: boolean }> {
  const requestHash = canonicalRequestHash(input);

  return withTransaction(pool, async (client) => {
    await acquireIdempotencyLock(client, customerId, idempotencyKey);

    const existing = await findIdempotencyRecord(client, customerId, idempotencyKey);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new ConflictError(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key was already used with a different request payload.',
        );
      }
      return { order: existing.response_body, replayed: true };
    }

    const restaurant = await findActiveRestaurant(client, input.restaurant_id);
    if (!restaurant) {
      throw new NotFoundError('Restaurant not found or inactive.');
    }

    const skus = input.items.map((i) => i.sku).filter((s): s is string => Boolean(s));
    const menuIds = input.items
      .map((i) => i.menu_item_id)
      .filter((id): id is string => Boolean(id));
    const menuRows = await findMenuItemsForRestaurant(client, input.restaurant_id, skus, menuIds);

    const bySku = new Map(menuRows.map((m) => [m.sku, m]));
    const byId = new Map(menuRows.map((m) => [m.id, m]));

    const snapshotItems: OrderItemResponse[] = [];
    let totalMinor = 0;

    for (const line of input.items) {
      const found = line.sku ? bySku.get(line.sku) : byId.get(line.menu_item_id!);
      if (!found) {
        throw new BadRequestError('One or more menu items do not exist for this restaurant.');
      }
      if (!found.is_available) {
        throw new BadRequestError(`Menu item "${found.name}" is currently unavailable.`);
      }
      const lineTotal = found.price_minor * line.quantity;
      totalMinor += lineTotal;
      if (!Number.isSafeInteger(totalMinor) || totalMinor > 2_000_000_000) {
        throw new BadRequestError('Order total exceeds maximum allowed amount.');
      }
      snapshotItems.push({
        menu_item_id: found.id,
        item_name: found.name,
        quantity: line.quantity,
        unit_price_minor: found.price_minor,
      });
    }

    const orderRow = await insertOrder(client, {
      customerId,
      restaurantId: input.restaurant_id,
      lat: input.delivery_location.lat,
      lng: input.delivery_location.lng,
      totalMinor,
    });

    await insertOrderItems(client, orderRow.id, snapshotItems);
    await appendOrderEvent(client, {
      orderId: orderRow.id,
      eventType: 'ORDER_PLACED',
      actorId: customerId,
      orderVersion: 1,
      payload: { total_minor: totalMinor, item_count: snapshotItems.length },
    });

    const responseBody = mapOrderResponse(orderRow, snapshotItems);
    await insertIdempotencyRecord(client, {
      customerId,
      idempotencyKey,
      requestHash,
      orderId: orderRow.id,
      responseBody,
    });

    return { order: responseBody, replayed: false };
  });
}

export async function getOrderDetails(
  pool: Pool,
  orderId: string,
  auth: AuthContext,
): Promise<OrderResponse> {
  return withTransaction(pool, async (client) => {
    const row = await findOrderById(client, orderId, false);
    if (!row) {
      throw new NotFoundError('Order not found.');
    }

    const isAllowed =
      auth.role === 'ADMIN' ||
      (auth.role === 'CUSTOMER' && row.customer_id === auth.actorId) ||
      (auth.role === 'RESTAURANT' && row.restaurant_id === auth.restaurantId) ||
      (auth.role === 'RIDER' && row.assigned_rider_id === auth.riderId);

    if (!isAllowed) {
      throw new ForbiddenError('You do not have permission to view this order.');
    }

    const items = await findOrderItems(client, orderId);
    return mapOrderResponse(row, items);
  });
}

export async function transitionOrderStatus(
  pool: Pool,
  orderId: string,
  auth: AuthContext,
  input: UpdateOrderStatusInput,
  publisher: DispatchQueuePublisher = createDefaultQueuePublisher(),
): Promise<OrderResponse> {
  let enqueuedJob: { id: string; generation: number } | undefined;

  const response = await withTransaction(pool, async (client) => {
    const row = await findOrderById(client, orderId, true);
    if (!row) {
      throw new NotFoundError('Order not found.');
    }

    validateOrderTransition({
      currentStatus: row.status,
      targetStatus: input.status,
      paymentStatus: row.payment_status,
      actorRole: auth.role,
      isOwningCustomer: auth.role === 'CUSTOMER' && row.customer_id === auth.actorId,
      isOwningRestaurant: auth.role === 'RESTAURANT' && row.restaurant_id === auth.restaurantId,
      isAssignedRider: auth.role === 'RIDER' && row.assigned_rider_id === auth.riderId,
    });

    const updated = await updateOrderStatus(client, orderId, input.status);

    if (input.status === 'READY') {
      enqueuedJob = await enqueueDispatchJob(client, orderId);
    } else if (input.status === 'DELIVERED') {
      await completeAcceptedOfferOnDelivery(client, orderId);
    }

    await appendOrderEvent(client, {
      orderId,
      eventType: `ORDER_${input.status}`,
      actorId: auth.actorId,
      orderVersion: updated.version,
      payload: input.reason ? { reason: input.reason } : {},
    });

    const items = await findOrderItems(client, orderId);
    return mapOrderResponse(updated, items, row.assigned_rider_id);
  });

  if (enqueuedJob) {
    await publishDispatchMessageSafely(publisher, {
      job_id: enqueuedJob.id,
      generation: enqueuedJob.generation,
    });
  }

  return response;
}
