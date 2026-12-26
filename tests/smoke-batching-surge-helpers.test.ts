import { describe, expect, it } from 'vitest';
import {
  filterMatchingOffers,
  finishSmokeCleanup,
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

    const unresolved = await reg.cleanup({
      getOrder: async (order) => {
        if (order.orderId === 'o2') return { body: { status: 'DELIVERED' } };
        throw new Error('verify failed');
      },
      transition: async () => {
        throw new Error('should not transition');
      },
    });
    expect(unresolved).toEqual([{ orderId: 'o1', status: 'READY', error: 'verify failed' }]);
  });

  it('cancels PLACED as the customer and ACCEPTED as the restaurant, then verifies', async () => {
    const reg = new SmokeFixtureRegistry('run-2');
    reg.registerActors({ restaurantToken: 'rest-token' });
    reg.registerOrder('placed', 'cust-token', 'PLACED');
    reg.registerOrder('accepted', 'cust-token', 'ACCEPTED');
    const transitions = [];
    const statuses = new Map([
      ['placed', 'PLACED'],
      ['accepted', 'ACCEPTED'],
    ]);

    const unresolved = await reg.cleanup({
      getOrder: async (order) => ({ body: { status: statuses.get(order.orderId) } }),
      transition: async (order, status, token) => {
        transitions.push({ orderId: order.orderId, status, token });
        statuses.set(order.orderId, status);
        return { body: { status } };
      },
    });

    expect(unresolved).toEqual([]);
    expect(transitions).toEqual([
      { orderId: 'placed', status: 'CANCELLED', token: 'cust-token' },
      { orderId: 'accepted', status: 'CANCELLED', token: 'rest-token' },
    ]);
  });

  it('completes READY and PICKED_UP through the rider and leaves terminal orders unchanged', async () => {
    const reg = new SmokeFixtureRegistry('run-3');
    reg.registerActors({ riderToken: 'rider-token' });
    reg.registerOrder('ready', 'cust', 'READY');
    reg.registerOrder('picked', 'cust', 'PICKED_UP');
    reg.registerOrder('done', 'cust', 'DELIVERED');
    reg.registerOrder('cancelled', 'cust', 'CANCELLED');
    const transitions = [];
    const statuses = new Map([
      ['ready', 'READY'],
      ['picked', 'PICKED_UP'],
      ['done', 'DELIVERED'],
      ['cancelled', 'CANCELLED'],
    ]);

    const unresolved = await reg.cleanup({
      getOrder: async (order) => ({ body: { status: statuses.get(order.orderId) } }),
      transition: async (order, status, token) => {
        transitions.push({ orderId: order.orderId, status, token });
        statuses.set(order.orderId, status);
        return { body: { status } };
      },
    });

    expect(unresolved).toEqual([]);
    expect(transitions).toEqual([
      { orderId: 'ready', status: 'PICKED_UP', token: 'rider-token' },
      { orderId: 'ready', status: 'DELIVERED', token: 'rider-token' },
      { orderId: 'picked', status: 'DELIVERED', token: 'rider-token' },
    ]);
  });

  it('reports the original error when READY completion is rejected and does not mask a primary failure', async () => {
    const reg = new SmokeFixtureRegistry('run-4');
    reg.registerActors({ riderToken: 'rider-token' });
    reg.registerOrder('ready', 'cust', 'READY');
    const transitions = [];

    const unresolved = await reg.cleanup({
      getOrder: async () => ({ body: { status: 'READY' } }),
      transition: async (order, status) => {
        transitions.push(status);
        throw new Error('PICKED_UP forbidden');
      },
    });
    expect(transitions).toEqual(['PICKED_UP']);
    expect(unresolved).toEqual([
      { orderId: 'ready', status: 'READY', error: 'PICKED_UP forbidden' },
    ]);

    await expect(
      finishSmokeCleanup(
        reg,
        {
          getOrder: async () => ({ body: { status: 'DELIVERED' } }),
          transition: async () => {
            throw new Error('cleanup should not replace the original error');
          },
        },
        new Error('dispatch assertion failed'),
      ),
    ).rejects.toThrow('dispatch assertion failed');
  });

  it('reports a status mismatch when the follow-up read disagrees', async () => {
    const reg = new SmokeFixtureRegistry('run-5');
    reg.registerOrder('placed', 'cust', 'PLACED');
    let reads = 0;
    const unresolved = await reg.cleanup({
      getOrder: async () => {
        reads += 1;
        return { body: { status: reads === 1 ? 'PLACED' : 'ACCEPTED' } };
      },
      transition: async () => ({ body: { status: 'CANCELLED' } }),
    });
    expect(unresolved).toEqual([
      {
        orderId: 'placed',
        status: 'ACCEPTED',
        expected: 'CANCELLED',
        error: 'verified status did not match cleanup result',
      },
    ]);
  });
});
