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

export class SmokeFixtureRegistry {
  constructor(runId) {
    this.runId = runId;
    this.orders = new Map();
    this.rider = null;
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

  async cleanup(cancelFn) {
    const unresolved = [];
    for (const order of this.getUnfinishedOrders()) {
      try {
        await cancelFn(order);
        order.status = 'CANCELLED';
      } catch {
        unresolved.push({ orderId: order.orderId, status: order.status });
      }
    }
    return unresolved;
  }
}
