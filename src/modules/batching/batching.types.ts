import type { EtaConfig } from '../tracking/eta.service.js';

export type RouteStopType = 'PICKUP' | 'DELIVERY';

export type PointId = 'RIDER' | 'PA' | 'DA' | 'PB' | 'DB';

export interface RouteStop {
  orderId: string;
  stopType: RouteStopType;
  restaurantId: string;
  latitude: number;
  longitude: number;
  cumulativeDistanceMeters: number;
  estimatedArrivalSeconds: number;
}

export interface BatchOrderInput {
  orderId: string;
  restaurantId: string;
  pickupLat: number;
  pickupLng: number;
  deliveryLat: number;
  deliveryLng: number;
  isPickedUp: boolean;
}

export interface BatchingConfig {
  enabled: boolean;
  maxPickupDistanceMeters: number;
  maxExtraDistanceMeters: number;
  maxExtraEtaSeconds: number;
  maxBatchSize: 2;
  etaConfig: EtaConfig;
}

export type BatchRejectionReason =
  | 'BATCHING_DISABLED'
  | 'NO_AVAILABLE_SLOT'
  | 'RIDER_OFFLINE'
  | 'RIDER_INACTIVE'
  | 'PICKUPS_TOO_FAR'
  | 'CUSTOMER_DETOUR_EXCEEDED'
  | 'CUSTOMER_ETA_EXCEEDED'
  | 'NO_FEASIBLE_ROUTE'
  | 'UNSUPPORTED_ROUTE_STATE'
  | 'LOCK_CONTENTION';

export interface BatchDecision {
  eligible: boolean;
  decision: 'COMPATIBLE' | BatchRejectionReason;
  total_distance_meters: number | null;
  total_eta_seconds: number | null;
  max_extra_distance_meters: number | null;
  max_extra_eta_seconds: number | null;
  stops: RouteStop[];
}
