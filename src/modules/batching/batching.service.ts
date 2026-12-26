import type { Queryable } from '../../db/query.js';
import type { EtaConfig } from '../tracking/eta.service.js';
import {
  computeDistanceMatrix,
  getRiderAcceptedOrders,
  getRiderLiveReservedOrders,
  type PointCoord,
} from './batching.repository.js';
import type {
  BatchDecision,
  BatchingConfig,
  BatchOrderInput,
  PointId,
  RouteStop,
} from './batching.types.js';
import {
  planSingleOrderRoute,
  planTwoOrderBatch,
  reconstructAcceptedRoute,
} from './routePlanner.js';

export function buildMatrixLookup(matrix: Map<string, number>) {
  return (from: PointId, to: PointId): number => {
    if (from === to) {
      return 0;
    }
    return matrix.get(`${from}:${to}`) ?? 0;
  };
}

export async function evaluateRiderBatchCompatibility(
  db: Queryable,
  input: {
    riderId: string;
    riderLat: number;
    riderLng: number;
    newOrder: BatchOrderInput;
    config: BatchingConfig;
  },
): Promise<BatchDecision> {
  const liveOrders = await getRiderLiveReservedOrders(db, input.riderId);

  if (liveOrders.length === 0) {
    const points: PointCoord[] = [
      { id: 'RIDER', lat: input.riderLat, lng: input.riderLng },
      { id: 'PA', lat: input.newOrder.pickupLat, lng: input.newOrder.pickupLng },
      { id: 'DA', lat: input.newOrder.deliveryLat, lng: input.newOrder.deliveryLng },
    ];
    const matrix = await computeDistanceMatrix(db, points);
    const single = planSingleOrderRoute(
      input.newOrder,
      buildMatrixLookup(matrix),
      input.config.etaConfig,
      'A',
    );
    return {
      eligible: true,
      decision: 'COMPATIBLE',
      total_distance_meters: single.totalDistanceMeters,
      total_eta_seconds: single.totalEtaSeconds,
      max_extra_distance_meters: 0,
      max_extra_eta_seconds: 0,
      stops: single.stops,
    };
  }

  if (!input.config.enabled) {
    return {
      eligible: false,
      decision: 'BATCHING_DISABLED',
      total_distance_meters: null,
      total_eta_seconds: null,
      max_extra_distance_meters: null,
      max_extra_eta_seconds: null,
      stops: [],
    };
  }

  if (liveOrders.length >= input.config.maxBatchSize) {
    return {
      eligible: false,
      decision: 'NO_AVAILABLE_SLOT',
      total_distance_meters: null,
      total_eta_seconds: null,
      max_extra_distance_meters: null,
      max_extra_eta_seconds: null,
      stops: [],
    };
  }

  const existingOrder = liveOrders[0]!;
  const points: PointCoord[] = [
    { id: 'RIDER', lat: input.riderLat, lng: input.riderLng },
    { id: 'PA', lat: existingOrder.pickupLat, lng: existingOrder.pickupLng },
    { id: 'DA', lat: existingOrder.deliveryLat, lng: existingOrder.deliveryLng },
    { id: 'PB', lat: input.newOrder.pickupLat, lng: input.newOrder.pickupLng },
    { id: 'DB', lat: input.newOrder.deliveryLat, lng: input.newOrder.deliveryLng },
  ];
  const matrix = await computeDistanceMatrix(db, points);
  return planTwoOrderBatch(existingOrder, input.newOrder, buildMatrixLookup(matrix), input.config);
}

/**
 * Reconstructs the current accepted route for a rider using authoritative database state.
 * Never exposes pending offers.
 */
export async function getAcceptedRiderRoute(
  db: Queryable,
  riderId: string,
  riderLat: number,
  riderLng: number,
  etaConfig: EtaConfig,
): Promise<RouteStop[]> {
  const acceptedOrders = await getRiderAcceptedOrders(db, riderId);
  if (acceptedOrders.length === 0) {
    return [];
  }

  const points: PointCoord[] = [{ id: 'RIDER', lat: riderLat, lng: riderLng }];
  if (acceptedOrders[0]) {
    points.push(
      { id: 'PA', lat: acceptedOrders[0].pickupLat, lng: acceptedOrders[0].pickupLng },
      { id: 'DA', lat: acceptedOrders[0].deliveryLat, lng: acceptedOrders[0].deliveryLng },
    );
  }
  if (acceptedOrders[1]) {
    points.push(
      { id: 'PB', lat: acceptedOrders[1].pickupLat, lng: acceptedOrders[1].pickupLng },
      { id: 'DB', lat: acceptedOrders[1].deliveryLat, lng: acceptedOrders[1].deliveryLng },
    );
  }

  const matrix = await computeDistanceMatrix(db, points);
  return reconstructAcceptedRoute(acceptedOrders, buildMatrixLookup(matrix), etaConfig);
}
