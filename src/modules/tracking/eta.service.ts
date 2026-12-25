import type { OrderStatus } from '../orders/orders.types.js';

export interface EtaConfig {
  avgSpeedKmh: number;
  roadFactor: number;
  pickupHandlingSeconds: number;
}

export interface EtaInput {
  status: OrderStatus;
  hasAssignedRider: boolean;
  riderOnline: boolean;
  riderToRestaurantMeters: number | null;
  restaurantToDeliveryMeters: number | null;
  riderToDeliveryMeters: number | null;
  now?: Date;
}

export interface EtaResult {
  eta_seconds: number | null;
  eta_minutes: number | null;
  estimated_delivery_at: string | null;
  distance_meters: number | null;
}

export function calculateEta(input: EtaInput, config: EtaConfig): EtaResult {
  if (config.avgSpeedKmh <= 0 || config.roadFactor < 1 || config.pickupHandlingSeconds < 0) {
    throw new Error('Invalid ETA configuration');
  }

  const now = input.now ?? new Date();

  if (input.status === 'DELIVERED') {
    return {
      eta_seconds: 0,
      eta_minutes: 0,
      estimated_delivery_at: now.toISOString(),
      distance_meters: 0,
    };
  }

  if (
    input.status === 'CANCELLED' ||
    !input.hasAssignedRider ||
    !input.riderOnline ||
    input.status === 'PLACED' ||
    input.status === 'ACCEPTED'
  ) {
    return {
      eta_seconds: null,
      eta_minutes: null,
      estimated_delivery_at: null,
      distance_meters: null,
    };
  }

  const speedMps = (config.avgSpeedKmh * 1000) / 3600;
  let straightMeters: number | null = null;
  let handlingSeconds = 0;

  if (input.status === 'READY') {
    if (input.riderToRestaurantMeters !== null && input.restaurantToDeliveryMeters !== null) {
      straightMeters = Math.max(
        0,
        input.riderToRestaurantMeters + input.restaurantToDeliveryMeters,
      );
      handlingSeconds = config.pickupHandlingSeconds;
    }
  } else if (input.status === 'PICKED_UP') {
    if (input.riderToDeliveryMeters !== null) {
      straightMeters = Math.max(0, input.riderToDeliveryMeters);
    }
  }

  if (straightMeters === null || !Number.isFinite(straightMeters)) {
    return {
      eta_seconds: null,
      eta_minutes: null,
      estimated_delivery_at: null,
      distance_meters: null,
    };
  }

  const adjustedMeters = Math.round(straightMeters * config.roadFactor);
  const etaSeconds = Math.max(0, Math.round(adjustedMeters / speedMps + handlingSeconds));
  const etaMinutes = Math.ceil(etaSeconds / 60);
  const estimatedDeliveryAt = new Date(now.getTime() + etaSeconds * 1000).toISOString();

  return {
    eta_seconds: etaSeconds,
    eta_minutes: etaMinutes,
    estimated_delivery_at: estimatedDeliveryAt,
    distance_meters: adjustedMeters,
  };
}
