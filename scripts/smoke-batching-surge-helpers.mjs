export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function filterMatchingOffers(offers, targetOrderIds, acceptedOrderIds) {
  const targetSet = new Set(targetOrderIds);
  const seen = new Set();
  const matched = [];
  for (const offer of offers ?? []) {
    if (
      offer &&
      typeof offer.order_id === 'string' &&
      targetSet.has(offer.order_id) &&
      !acceptedOrderIds.has(offer.order_id) &&
      !seen.has(offer.order_id)
    ) {
      seen.add(offer.order_id);
      matched.push(offer);
    }
  }
  return matched;
}

export function validateSharedRoute(route, orderIdA, orderIdB) {
  if (!route || route.batched !== true || route.active_orders !== 2) {
    throw new Error(`Expected batched=true and active_orders=2, got ${JSON.stringify(route)}`);
  }
  if (!Array.isArray(route.stops) || route.stops.length !== 4) {
    throw new Error(`Expected 4 stops, got ${route.stops?.length}`);
  }
  const counts = new Map([
    [`PICKUP:${orderIdA}`, 0],
    [`DELIVERY:${orderIdA}`, 0],
    [`PICKUP:${orderIdB}`, 0],
    [`DELIVERY:${orderIdB}`, 0],
  ]);
  for (const stop of route.stops) {
    const key = `${stop.type}:${stop.order_id}`;
    if (!counts.has(key)) {
      throw new Error(`Unexpected stop ${key} in route`);
    }
    counts.set(key, counts.get(key) + 1);
  }
  for (const [key, count] of counts.entries()) {
    if (count !== 1) {
      throw new Error(`Expected exactly 1 ${key} stop, got ${count}`);
    }
  }
  return route.stops.map((s) => `${s.type}-${s.order_id === orderIdA ? 'A' : 'B'}`);
}

function cleanupErrorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

export class SmokeFixtureRegistry {
  constructor(runId) {
    this.runId = runId;
    this.orders = new Map();
    this.restaurantToken = null;
    this.riderToken = null;
  }

  registerActors({ restaurantToken = null, riderToken = null } = {}) {
    this.restaurantToken = restaurantToken;
    this.riderToken = riderToken;
  }

  registerOrder(orderId, customerToken, status = 'PLACED') {
    this.orders.set(orderId, { orderId, customerToken, status });
  }

  updateOrderStatus(orderId, status) {
    const entry = this.orders.get(orderId);
    if (entry) {
      entry.status = status;
    }
  }

  getUnfinishedOrders() {
    return Array.from(this.orders.values()).filter(
      (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
    );
  }

  /**
   * Settles only this registry's orders.
   * PLACED: owning customer cancels.
   * ACCEPTED: owning restaurant cancels.
   * READY/PICKED_UP: assigned rider completes, one step at a time.
   * DELIVERED/CANCELLED: no mutation.
   * Each action is confirmed with a follow-up read. Failures stay unresolved
   * and keep the original error message.
   */
  async cleanup(ops) {
    const unresolved = [];
    for (const order of this.orders.values()) {
      try {
        const current = await ops.getOrder(order);
        const status = current?.body?.status;
        if (typeof status !== 'string') {
          throw new Error('cleanup verify missing status');
        }
        order.status = status;
        if (status === 'DELIVERED' || status === 'CANCELLED') {
          continue;
        }

        const expected = await this.#settle(order, status, ops);
        const verified = await ops.getOrder(order);
        const verifiedStatus = verified?.body?.status;
        if (verifiedStatus !== expected) {
          unresolved.push({
            orderId: order.orderId,
            status: typeof verifiedStatus === 'string' ? verifiedStatus : order.status,
            expected,
            error: 'verified status did not match cleanup result',
          });
          continue;
        }
        order.status = verifiedStatus;
      } catch (err) {
        unresolved.push({
          orderId: order.orderId,
          status: order.status,
          error: cleanupErrorMessage(err),
        });
      }
    }
    return unresolved;
  }

  async #settle(order, status, ops) {
    if (status === 'PLACED') {
      await ops.transition(order, 'CANCELLED', order.customerToken);
      return 'CANCELLED';
    }
    if (status === 'ACCEPTED') {
      if (!this.restaurantToken) {
        throw new Error('missing restaurant token for ACCEPTED cancellation');
      }
      await ops.transition(order, 'CANCELLED', this.restaurantToken);
      return 'CANCELLED';
    }
    if (status === 'READY' || status === 'PICKED_UP') {
      if (!this.riderToken) {
        throw new Error('missing rider token for fixture completion');
      }
      if (status === 'READY') {
        await ops.transition(order, 'PICKED_UP', this.riderToken);
      }
      await ops.transition(order, 'DELIVERED', this.riderToken);
      return 'DELIVERED';
    }
    throw new Error(`unsupported fixture status ${status}`);
  }
}

export async function finishSmokeCleanup(registry, ops, primaryError) {
  const unresolved = await registry.cleanup(ops);
  if (unresolved.length > 0) {
    console.error('Unresolved smoke fixtures:', JSON.stringify(unresolved));
  }
  if (primaryError) {
    throw primaryError;
  }
  if (unresolved.length > 0) {
    throw new Error(
      `Unresolved smoke fixtures: ${unresolved.map((item) => item.orderId).join(', ')}`,
    );
  }
  return unresolved;
}
