import { describe, expect, it } from 'vitest';
import type {
  BatchingConfig,
  BatchOrderInput,
  PointId,
} from '../src/modules/batching/batching.types.js';
import {
  planSingleOrderRoute,
  planTwoOrderBatch,
  reconstructAcceptedRoute,
  validateBatchingConfig,
} from '../src/modules/batching/routePlanner.js';

const defaultEtaConfig = {
  avgSpeedKmh: 20, // 5.5556 m/s
  roadFactor: 1.0, // 1.0 for exact hand-calculable unit tests
  pickupHandlingSeconds: 120,
};

const defaultConfig: BatchingConfig = {
  enabled: true,
  maxPickupDistanceMeters: 1500,
  maxExtraDistanceMeters: 1500,
  maxExtraEtaSeconds: 300,
  maxBatchSize: 2,
  etaConfig: defaultEtaConfig,
};

function makeMatrix(pairs: Record<string, number>) {
  return (from: PointId, to: PointId): number => {
    if (from === to) return 0;
    return pairs[`${from}:${to}`] ?? pairs[`${to}:${from}`] ?? 0;
  };
}

const orderA: BatchOrderInput = {
  orderId: 'order-a',
  restaurantId: 'rest-1',
  pickupLat: 12.9716,
  pickupLng: 77.5946,
  deliveryLat: 12.9816,
  deliveryLng: 77.6046,
  isPickedUp: false,
};

const orderB: BatchOrderInput = {
  orderId: 'order-b',
  restaurantId: 'rest-2',
  pickupLat: 12.9726,
  pickupLng: 77.5956,
  deliveryLat: 12.9826,
  deliveryLng: 77.6056,
  isPickedUp: false,
};

describe('Route Planner Unit Tests', () => {
  it('1. plans single-order normal delivery', () => {
    const dist = makeMatrix({ 'RIDER:PA': 500, 'PA:DA': 1000 });
    const res = planSingleOrderRoute(orderA, dist, defaultEtaConfig, 'A');
    expect(res.totalDistanceMeters).toBe(1500);
    // 500m / 5.5556 + 120 = 210s; 1000m / 5.5556 = 180s -> 390s
    expect(res.totalEtaSeconds).toBe(390);
    expect(res.stops.map((s) => s.stopType)).toEqual(['PICKUP', 'DELIVERY']);
  });

  it('2. batches same restaurant and nearby customer destinations', () => {
    const sameRestB: BatchOrderInput = { ...orderB, restaurantId: 'rest-1' };
    const dist = makeMatrix({
      'RIDER:PA': 400,
      'RIDER:PB': 400,
      'PA:PB': 0,
      'PA:DA': 1000,
      'PB:DA': 1000,
      'PA:DB': 1100,
      'PB:DB': 1100,
      'DA:DB': 200,
    });
    const res = planTwoOrderBatch(orderA, sameRestB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    expect(res.decision).toBe('COMPATIBLE');
    expect(res.total_distance_meters).toBe(1600);
    expect(res.max_extra_distance_meters).toBe(100);
  });

  it('3. batches nearby restaurants and compatible delivery directions', () => {
    const dist = makeMatrix({
      'RIDER:PA': 300,
      'RIDER:PB': 600,
      'PA:PB': 300,
      'PA:DA': 1200,
      'PB:DA': 900,
      'PA:DB': 1400,
      'PB:DB': 1100,
      'DA:DB': 200,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    expect(res.decision).toBe('COMPATIBLE');
    expect(res.stops.map((s) => `${s.stopType}:${s.orderId}`)).toEqual([
      'PICKUP:order-a',
      'PICKUP:order-b',
      'DELIVERY:order-a',
      'DELIVERY:order-b',
    ]);
  });

  it('4. rejects widely separated pickup locations', () => {
    const dist = makeMatrix({ 'PA:PB': 2000 });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(false);
    expect(res.decision).toBe('PICKUPS_TOO_FAR');
  });

  it('5. rejects opposite delivery directions exceeding detour limits', () => {
    const dist = makeMatrix({
      'RIDER:PA': 200,
      'RIDER:PB': 200,
      'PA:PB': 100,
      'PA:DA': 1000,
      'PB:DA': 1000,
      'PA:DB': 1000,
      'PB:DB': 1000,
      'DA:DB': 2000,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(false);
    expect(res.decision).toBe('CUSTOMER_DETOUR_EXCEEDED');
  });

  it('6. handles existing order already picked up', () => {
    const pickedUpA: BatchOrderInput = { ...orderA, isPickedUp: true };
    const dist = makeMatrix({
      'RIDER:DA': 1000,
      'RIDER:PB': 300,
      'PB:DA': 800,
      'PB:DB': 1000,
      'DA:DB': 200,
    });
    const res = planTwoOrderBatch(pickedUpA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    expect(res.stops.map((s) => `${s.stopType}:${s.orderId}`)).toEqual([
      'PICKUP:order-b',
      'DELIVERY:order-a',
      'DELIVERY:order-b',
    ]);
  });

  it('7. reconstructs two already picked-up orders without pickup stops', () => {
    const pickedA: BatchOrderInput = { ...orderA, isPickedUp: true };
    const pickedB: BatchOrderInput = { ...orderB, isPickedUp: true };
    const dist = makeMatrix({
      'RIDER:DA': 500,
      'RIDER:DB': 900,
      'DA:DB': 400,
    });
    const stops = reconstructAcceptedRoute([pickedA, pickedB], dist, defaultEtaConfig);
    expect(stops.map((s) => `${s.stopType}:${s.orderId}`)).toEqual([
      'DELIVERY:order-a',
      'DELIVERY:order-b',
    ]);
  });

  it('8. never schedules delivery before pickup', () => {
    const dist = makeMatrix({
      'RIDER:PA': 300,
      'RIDER:PB': 400,
      'PA:PB': 200,
      'PA:DA': 500,
      'PB:DA': 500,
      'PA:DB': 600,
      'PB:DB': 600,
      'DA:DB': 200,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    const idxPA = res.stops.findIndex((s) => s.orderId === 'order-a' && s.stopType === 'PICKUP');
    const idxDA = res.stops.findIndex((s) => s.orderId === 'order-a' && s.stopType === 'DELIVERY');
    const idxPB = res.stops.findIndex((s) => s.orderId === 'order-b' && s.stopType === 'PICKUP');
    const idxDB = res.stops.findIndex((s) => s.orderId === 'order-b' && s.stopType === 'DELIVERY');
    expect(idxPA).toBeLessThan(idxDA);
    expect(idxPB).toBeLessThan(idxDB);
  });

  it('9. handles identical restaurant coordinates', () => {
    const sameRestB: BatchOrderInput = {
      ...orderB,
      restaurantId: 'rest-1',
      pickupLat: orderA.pickupLat,
      pickupLng: orderA.pickupLng,
    };
    const dist = makeMatrix({
      'RIDER:PA': 200,
      'RIDER:PB': 200,
      'PA:PB': 0,
      'PA:DA': 500,
      'PB:DA': 500,
      'PA:DB': 600,
      'PB:DB': 600,
      'DA:DB': 100,
    });
    const res = planTwoOrderBatch(orderA, sameRestB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
  });

  it('10. handles identical customer destinations', () => {
    const dist = makeMatrix({
      'RIDER:PA': 200,
      'RIDER:PB': 300,
      'PA:PB': 100,
      'PA:DA': 500,
      'PB:DA': 400,
      'PA:DB': 500,
      'PB:DB': 400,
      'DA:DB': 0,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
  });

  it('11. handles zero-distance routes without division by zero', () => {
    const dist = makeMatrix({});
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    expect(res.total_distance_meters).toBe(0);
    expect(res.total_eta_seconds).toBe(240);
  });

  it('12. uses deterministic tie-breaking', () => {
    const dist = makeMatrix({
      'RIDER:PA': 300,
      'RIDER:PB': 300,
      'PA:PB': 200,
      'PA:DA': 500,
      'PB:DA': 500,
      'PA:DB': 500,
      'PB:DB': 500,
      'DA:DB': 200,
    });
    const res1 = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    const res2 = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res1).toEqual(res2);
    expect(res1.stops.map((s) => `${s.stopType}:${s.orderId}`)).toEqual([
      'PICKUP:order-a',
      'PICKUP:order-b',
      'DELIVERY:order-a',
      'DELIVERY:order-b',
    ]);
  });

  it('13. enforces pickup threshold exact boundary', () => {
    const distAtLimit = makeMatrix({ 'PA:PB': 1500, 'RIDER:PA': 100, 'PA:DA': 500, 'PB:DB': 500 });
    const resAtLimit = planTwoOrderBatch(orderA, orderB, distAtLimit, defaultConfig);
    expect(resAtLimit.decision).not.toBe('PICKUPS_TOO_FAR');

    const distOver = makeMatrix({ 'PA:PB': 1501 });
    const resOver = planTwoOrderBatch(orderA, orderB, distOver, defaultConfig);
    expect(resOver.decision).toBe('PICKUPS_TOO_FAR');
  });

  it('14. enforces additional distance exact boundary', () => {
    const dist = makeMatrix({
      'RIDER:PA': 100,
      'RIDER:PB': 100,
      'PA:PB': 100,
      'PA:DA': 1000,
      'PB:DA': 1000,
      'PA:DB': 1000,
      'PB:DB': 1000,
      'DA:DB': 1400,
    });
    // Solo A = 1100, Batch DA = 100 + 100 + 1000 = 1200 (extra 100), Batch DB = 1200 + 1400 = 2600 (extra 1500)
    const distTestConfig = { ...defaultConfig, maxExtraEtaSeconds: 500 };
    const resExact = planTwoOrderBatch(orderA, orderB, dist, distTestConfig);
    expect(resExact.eligible).toBe(true);
    expect(resExact.max_extra_distance_meters).toBe(1500);

    const resOver = planTwoOrderBatch(orderA, orderB, dist, {
      ...distTestConfig,
      maxExtraDistanceMeters: 1499,
    });
    expect(resOver.eligible).toBe(false);
    expect(resOver.decision).toBe('CUSTOMER_DETOUR_EXCEEDED');
  });

  it('15. enforces ETA detour exact boundary', () => {
    const dist = makeMatrix({
      'RIDER:PA': 100,
      'RIDER:PB': 100,
      'PA:PB': 100,
      'PA:DA': 1000,
      'PB:DA': 1000,
      'PA:DB': 1000,
      'PB:DB': 1000,
      'DA:DB': 500,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    const exactEtaLimit = res.max_extra_eta_seconds!;
    const resTight = planTwoOrderBatch(orderA, orderB, dist, {
      ...defaultConfig,
      maxExtraEtaSeconds: exactEtaLimit - 1,
    });
    expect(resTight.eligible).toBe(false);
    expect(resTight.decision).toBe('CUSTOMER_ETA_EXCEEDED');
  });

  it('16. counts pickup handling once per shared restaurant visit', () => {
    const sameRestB: BatchOrderInput = { ...orderB, restaurantId: 'rest-1' };
    const dist = makeMatrix({
      'RIDER:PA': 0,
      'RIDER:PB': 0,
      'PA:PB': 0,
      'PA:DA': 0,
      'PB:DA': 0,
      'PA:DB': 0,
      'PB:DB': 0,
      'DA:DB': 0,
    });
    const res = planTwoOrderBatch(orderA, sameRestB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    expect(res.total_eta_seconds).toBe(120);
  });

  it('17. returns BATCHING_DISABLED when batching is disabled', () => {
    const dist = makeMatrix({});
    const res = planTwoOrderBatch(orderA, orderB, dist, { ...defaultConfig, enabled: false });
    expect(res.eligible).toBe(false);
    expect(res.decision).toBe('BATCHING_DISABLED');
  });

  it('18. rejects invalid configuration values', () => {
    expect(() =>
      validateBatchingConfig({ ...defaultConfig, maxPickupDistanceMeters: -1 }),
    ).toThrow();
    expect(() =>
      validateBatchingConfig({ ...defaultConfig, maxExtraDistanceMeters: Number.NaN }),
    ).toThrow();
    expect(() =>
      validateBatchingConfig({
        ...defaultConfig,
        etaConfig: { ...defaultEtaConfig, avgSpeedKmh: 0 },
      }),
    ).toThrow();
  });

  it('19. excludes sequential-only routes from genuine batching', () => {
    // Only sequential PA->DA->PB->DB would have small detour if PA->DA is 500, DA->PB is 100, PB->DB is 500
    // but shared pickup PA->PB is 2000m (> 1500m), so it must be rejected.
    const dist = makeMatrix({
      'RIDER:PA': 100,
      'PA:DA': 500,
      'DA:PB': 100,
      'PB:DB': 500,
      'PA:PB': 2000,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(false);
    expect(res.decision).toBe('PICKUPS_TOO_FAR');
  });

  it('20. computes accurate per-customer cumulative distance and ETA', () => {
    const dist = makeMatrix({
      'RIDER:PA': 500,
      'RIDER:PB': 1000,
      'PA:PB': 500,
      'PA:DA': 1500,
      'PB:DA': 1000,
      'PA:DB': 2000,
      'PB:DB': 1500,
      'DA:DB': 500,
    });
    const res = planTwoOrderBatch(orderA, orderB, dist, defaultConfig);
    expect(res.eligible).toBe(true);
    expect(res.stops[0]?.cumulativeDistanceMeters).toBe(500);
    expect(res.stops[1]?.cumulativeDistanceMeters).toBe(1000);
    expect(res.stops[2]?.cumulativeDistanceMeters).toBe(2000);
    expect(res.stops[3]?.cumulativeDistanceMeters).toBe(2500);
  });
});
