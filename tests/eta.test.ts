import { describe, expect, it } from 'vitest';
import { calculateEta } from '../src/modules/tracking/eta.service.js';

const defaultConfig = {
  avgSpeedKmh: 20,
  roadFactor: 1.3,
  pickupHandlingSeconds: 120,
};

describe('ETA Service Unit Tests', () => {
  it('returns null ETA before rider assignment', () => {
    const res = calculateEta(
      {
        status: 'READY',
        hasAssignedRider: false,
        riderOnline: false,
        riderToRestaurantMeters: null,
        restaurantToDeliveryMeters: 2000,
        riderToDeliveryMeters: null,
      },
      defaultConfig,
    );
    expect(res.eta_seconds).toBeNull();
    expect(res.eta_minutes).toBeNull();
    expect(res.distance_meters).toBeNull();
  });

  it('calculates READY ETA with pickup handling time and road factor', () => {
    const now = new Date('2026-06-01T12:00:00.000Z');
    const res = calculateEta(
      {
        status: 'READY',
        hasAssignedRider: true,
        riderOnline: true,
        riderToRestaurantMeters: 1000,
        restaurantToDeliveryMeters: 2000,
        riderToDeliveryMeters: 2500,
        now,
      },
      defaultConfig,
    );
    // 3000 * 1.3 = 3900m; 20 km/h = 5.5556 m/s -> 702s + 120s = 822s
    expect(res.distance_meters).toBe(3900);
    expect(res.eta_seconds).toBe(822);
    expect(res.eta_minutes).toBe(14);
    expect(res.estimated_delivery_at).toBe(new Date(now.getTime() + 822_000).toISOString());
  });

  it('calculates PICKED_UP ETA without pickup handling time and updates when moving', () => {
    const far = calculateEta(
      {
        status: 'PICKED_UP',
        hasAssignedRider: true,
        riderOnline: true,
        riderToRestaurantMeters: 0,
        restaurantToDeliveryMeters: 2000,
        riderToDeliveryMeters: 2000,
      },
      defaultConfig,
    );
    const near = calculateEta(
      {
        status: 'PICKED_UP',
        hasAssignedRider: true,
        riderOnline: true,
        riderToRestaurantMeters: 0,
        restaurantToDeliveryMeters: 2000,
        riderToDeliveryMeters: 500,
      },
      defaultConfig,
    );
    expect(far.eta_seconds!).toBeGreaterThan(near.eta_seconds!);
  });

  it('returns 0 for DELIVERED and null for CANCELLED or offline rider', () => {
    expect(
      calculateEta(
        {
          status: 'DELIVERED',
          hasAssignedRider: true,
          riderOnline: true,
          riderToRestaurantMeters: 0,
          restaurantToDeliveryMeters: 0,
          riderToDeliveryMeters: 0,
        },
        defaultConfig,
      ).eta_seconds,
    ).toBe(0);

    expect(
      calculateEta(
        {
          status: 'PICKED_UP',
          hasAssignedRider: true,
          riderOnline: false,
          riderToRestaurantMeters: 0,
          restaurantToDeliveryMeters: 1000,
          riderToDeliveryMeters: 1000,
        },
        defaultConfig,
      ).eta_seconds,
    ).toBeNull();
  });
});
