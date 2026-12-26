import type { Queryable } from '../../db/query.js';
import { calculateEta, type EtaConfig, type EtaResult } from '../tracking/eta.service.js';
import type { OrderStatus } from '../orders/orders.types.js';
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

export interface RiderRouteStopResponse {
  sequence: number;
  type: 'PICKUP' | 'DELIVERY';
  order_id: string;
  location: {
    lat: number;
    lng: number;
  };
  cumulative_distance_meters: number | null;
  eta_seconds: number | null;
}

export interface RiderRouteResponse {
  rider_id: string;
  batched: boolean;
  active_orders: number;
  total_distance_meters: number | null;
  total_eta_seconds: number | null;
  stops: RiderRouteStopResponse[];
}

export async function getRiderAcceptedRouteResponse(
  db: Queryable,
  riderId: string,
  etaConfig: EtaConfig,
): Promise<RiderRouteResponse> {
  const acceptedOrders = await getRiderAcceptedOrders(db, riderId);
  if (acceptedOrders.length === 0) {
    return {
      rider_id: riderId,
      batched: false,
      active_orders: 0,
      total_distance_meters: 0,
      total_eta_seconds: 0,
      stops: [],
    };
  }

  const locRes = await db.query<{ lat: number; lng: number; is_online: boolean }>(
    `SELECT
       ST_Y(location::geometry) AS lat,
       ST_X(location::geometry) AS lng,
       (received_at > statement_timestamp() - interval '60 seconds') AS is_online
     FROM rider_locations
     WHERE rider_id = $1`,
    [riderId],
  );
  const loc = locRes.rows[0];

  if (!loc || !loc.is_online) {
    const fallbackStops: RiderRouteStopResponse[] = [];
    let seq = 1;
    for (const o of acceptedOrders) {
      if (!o.isPickedUp) {
        fallbackStops.push({
          sequence: seq++,
          type: 'PICKUP',
          order_id: o.orderId,
          location: { lat: o.pickupLat, lng: o.pickupLng },
          cumulative_distance_meters: null,
          eta_seconds: null,
        });
      }
    }
    for (const o of acceptedOrders) {
      fallbackStops.push({
        sequence: seq++,
        type: 'DELIVERY',
        order_id: o.orderId,
        location: { lat: o.deliveryLat, lng: o.deliveryLng },
        cumulative_distance_meters: null,
        eta_seconds: null,
      });
    }

    return {
      rider_id: riderId,
      batched: acceptedOrders.length >= 2,
      active_orders: acceptedOrders.length,
      total_distance_meters: null,
      total_eta_seconds: null,
      stops: fallbackStops,
    };
  }

  const stops = await getAcceptedRiderRoute(
    db,
    riderId,
    Number(loc.lat),
    Number(loc.lng),
    etaConfig,
  );
  const lastStop = stops[stops.length - 1];

  return {
    rider_id: riderId,
    batched: acceptedOrders.length >= 2,
    active_orders: acceptedOrders.length,
    total_distance_meters: lastStop ? lastStop.cumulativeDistanceMeters : 0,
    total_eta_seconds: lastStop ? lastStop.estimatedArrivalSeconds : 0,
    stops: stops.map((s, idx) => ({
      sequence: idx + 1,
      type: s.stopType,
      order_id: s.orderId,
      location: { lat: s.latitude, lng: s.longitude },
      cumulative_distance_meters: s.cumulativeDistanceMeters,
      eta_seconds: s.estimatedArrivalSeconds,
    })),
  };
}

export async function calculateRouteAwareCustomerEta(
  db: Queryable,
  input: {
    order_id: string;
    status: OrderStatus;
    assigned_rider_id: string | null;
    rider_online: boolean;
    rider_lat: number | null;
    rider_lng: number | null;
    rider_to_restaurant_meters: number | null;
    restaurant_to_delivery_meters: number | null;
    rider_to_delivery_meters: number | null;
  },
  etaConfig: EtaConfig,
): Promise<EtaResult> {
  if (
    (input.status === 'READY' || input.status === 'PICKED_UP') &&
    input.assigned_rider_id &&
    input.rider_online &&
    input.rider_lat !== null &&
    input.rider_lng !== null
  ) {
    const stops = await getAcceptedRiderRoute(
      db,
      input.assigned_rider_id,
      input.rider_lat,
      input.rider_lng,
      etaConfig,
    );
    const deliveryStop = stops.find(
      (s) => s.orderId === input.order_id && s.stopType === 'DELIVERY',
    );
    if (deliveryStop) {
      const etaSeconds = Math.max(0, deliveryStop.estimatedArrivalSeconds);
      return {
        eta_seconds: etaSeconds,
        eta_minutes: Math.ceil(etaSeconds / 60),
        estimated_delivery_at: new Date(Date.now() + etaSeconds * 1000).toISOString(),
        distance_meters: deliveryStop.cumulativeDistanceMeters,
      };
    }
  }

  return calculateEta(
    {
      status: input.status,
      hasAssignedRider: Boolean(input.assigned_rider_id),
      riderOnline: input.rider_online,
      riderToRestaurantMeters: input.rider_to_restaurant_meters,
      restaurantToDeliveryMeters: input.restaurant_to_delivery_meters,
      riderToDeliveryMeters: input.rider_to_delivery_meters,
    },
    etaConfig,
  );
}
