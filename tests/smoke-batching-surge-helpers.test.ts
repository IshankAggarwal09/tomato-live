import { describe, expect, it } from 'vitest';
import {
  filterMatchingOffers,
  haversineMeters,
  SmokeFixtureRegistry,
  validateSharedRoute,
} from '../scripts/smoke-batching-surge-helpers.mjs';

describe('Smoke Batching & Surge Helpers', () => {
  it('filters offers by exact target order IDs and deduplicates', () => {
    const offers = [
      { offer_id: 'o1', order_id: 'order-other' },
      { offer_id: 'o2', order_id: 'order-a' },
      { offer_id: 'o3', order_id: 'order-a' },
      { offer_id: 'o4', order_id: 'order-b' },
    ];
    const matched = filterMatchingOffers(offers, ['order-a', 'order-b'], new Set(['order-b']));
    expect(matched).toEqual([{ offer_id: 'o2', order_id: 'order-a' }]);
  });

  it('validates a genuine 4-stop shared route and rejects incomplete routes', () => {
    const valid = {
      batched: true,
      active_orders: 2,
      stops: [
        { type: 'PICKUP', order_id: 'a' },
        { type: 'PICKUP', order_id: 'b' },
        { type: 'DELIVERY', order_id: 'a' },
        { type: 'DELIVERY', order_id: 'b' },
      ],
    };
    expect(validateSharedRoute(valid, 'a', 'b')).toEqual([
      'PICKUP-A',
      'PICKUP-B',
      'DELIVERY-A',
      'DELIVERY-B',
    ]);
    expect(() =>
      validateSharedRoute({ batched: false, active_orders: 1, stops: [] }, 'a', 'b'),
    ).toThrow();
  });

  it('computes Haversine distance accurately', () => {
    const d = haversineMeters(12.9716, 77.5946, 13.0256, 77.5946);
    expect(d).toBeGreaterThan(5900);
    expect(d).toBeLessThan(6100);
  });

  it('tracks unfinished orders in SmokeFixtureRegistry and reports unresolved on cleanup failure', async () => {
    const reg = new SmokeFixtureRegistry('run-1');
    reg.registerOrder('o1', 'tok1', 'READY');
    reg.registerOrder('o2', 'tok2', 'DELIVERED');
    expect(reg.getUnfinishedOrders().map((o) => o.orderId)).toEqual(['o1']);

    const unresolved = await reg.cleanup(async () => {
      throw new Error('cancel failed');
    });
    expect(unresolved).toEqual([{ orderId: 'o1', status: 'READY' }]);
  });
});
