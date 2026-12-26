import type { EtaConfig } from '../tracking/eta.service.js';
import type {
  BatchDecision,
  BatchingConfig,
  BatchOrderInput,
  BatchRejectionReason,
  PointId,
  RouteStop,
} from './batching.types.js';

export type DistanceLookup = (from: PointId, to: PointId) => number;

export function validateBatchingConfig(config: BatchingConfig): void {
  const { maxPickupDistanceMeters, maxExtraDistanceMeters, maxExtraEtaSeconds, etaConfig } = config;
  if (
    !Number.isFinite(maxPickupDistanceMeters) ||
    maxPickupDistanceMeters < 0 ||
    !Number.isFinite(maxExtraDistanceMeters) ||
    maxExtraDistanceMeters < 0 ||
    !Number.isFinite(maxExtraEtaSeconds) ||
    maxExtraEtaSeconds < 0
  ) {
    throw new Error('Invalid batching thresholds: must be finite non-negative numbers');
  }
  if (
    !Number.isFinite(etaConfig.avgSpeedKmh) ||
    etaConfig.avgSpeedKmh <= 0 ||
    !Number.isFinite(etaConfig.roadFactor) ||
    etaConfig.roadFactor < 1 ||
    !Number.isFinite(etaConfig.pickupHandlingSeconds) ||
    etaConfig.pickupHandlingSeconds < 0
  ) {
    throw new Error('Invalid ETA configuration for batching');
  }
}

export function planSingleOrderRoute(
  order: BatchOrderInput,
  getDistance: DistanceLookup,
  etaConfig: EtaConfig,
  prefix: 'A' | 'B' = 'A',
): { totalDistanceMeters: number; totalEtaSeconds: number; stops: RouteStop[] } {
  const speedMps = (etaConfig.avgSpeedKmh * 1000) / 3600;
  const pickupPoint: PointId = prefix === 'A' ? 'PA' : 'PB';
  const deliveryPoint: PointId = prefix === 'A' ? 'DA' : 'DB';

  const stops: RouteStop[] = [];
  let cumulativeAdjustedMeters = 0;
  let cumulativeSeconds = 0;
  let currentPoint: PointId = 'RIDER';

  if (!order.isPickedUp) {
    const legStraight = Math.max(0, getDistance(currentPoint, pickupPoint));
    const legAdjusted = Math.round(legStraight * etaConfig.roadFactor);
    cumulativeAdjustedMeters += legAdjusted;
    cumulativeSeconds += Math.max(
      0,
      Math.round(legAdjusted / speedMps + etaConfig.pickupHandlingSeconds),
    );
    stops.push({
      orderId: order.orderId,
      stopType: 'PICKUP',
      restaurantId: order.restaurantId,
      latitude: order.pickupLat,
      longitude: order.pickupLng,
      cumulativeDistanceMeters: cumulativeAdjustedMeters,
      estimatedArrivalSeconds: cumulativeSeconds,
    });
    currentPoint = pickupPoint;
  }

  const deliveryStraight = Math.max(0, getDistance(currentPoint, deliveryPoint));
  const deliveryAdjusted = Math.round(deliveryStraight * etaConfig.roadFactor);
  cumulativeAdjustedMeters += deliveryAdjusted;
  cumulativeSeconds += Math.max(0, Math.round(deliveryAdjusted / speedMps));

  stops.push({
    orderId: order.orderId,
    stopType: 'DELIVERY',
    restaurantId: order.restaurantId,
    latitude: order.deliveryLat,
    longitude: order.deliveryLng,
    cumulativeDistanceMeters: cumulativeAdjustedMeters,
    estimatedArrivalSeconds: cumulativeSeconds,
  });

  return {
    totalDistanceMeters: cumulativeAdjustedMeters,
    totalEtaSeconds: cumulativeSeconds,
    stops,
  };
}

function getCandidatePermutations(orderA: BatchOrderInput, orderB: BatchOrderInput): PointId[][] {
  if (!orderA.isPickedUp && !orderB.isPickedUp) {
    return [
      ['PA', 'PB', 'DA', 'DB'],
      ['PA', 'PB', 'DB', 'DA'],
      ['PB', 'PA', 'DA', 'DB'],
      ['PB', 'PA', 'DB', 'DA'],
    ];
  }
  if (orderA.isPickedUp && !orderB.isPickedUp) {
    return [
      ['PB', 'DA', 'DB'],
      ['PB', 'DB', 'DA'],
    ];
  }
  if (!orderA.isPickedUp && orderB.isPickedUp) {
    return [
      ['PA', 'DA', 'DB'],
      ['PA', 'DB', 'DA'],
    ];
  }
  return [
    ['DA', 'DB'],
    ['DB', 'DA'],
  ];
}

function evaluatePermutation(
  sequence: PointId[],
  orderA: BatchOrderInput,
  orderB: BatchOrderInput,
  getDistance: DistanceLookup,
  etaConfig: EtaConfig,
): {
  stops: RouteStop[];
  totalDistanceMeters: number;
  totalEtaSeconds: number;
  deliveryA: RouteStop;
  deliveryB: RouteStop;
} {
  const speedMps = (etaConfig.avgSpeedKmh * 1000) / 3600;
  const stops: RouteStop[] = [];
  let currentPoint: PointId = 'RIDER';
  let cumulativeAdjustedMeters = 0;
  let cumulativeSeconds = 0;
  let lastPickupRestaurantId: string | null = null;
  let deliveryA: RouteStop | undefined;
  let deliveryB: RouteStop | undefined;

  for (const point of sequence) {
    const isOrderA = point === 'PA' || point === 'DA';
    const order = isOrderA ? orderA : orderB;
    const isPickup = point === 'PA' || point === 'PB';

    const legStraight = Math.max(0, getDistance(currentPoint, point));
    const legAdjusted = Math.round(legStraight * etaConfig.roadFactor);
    cumulativeAdjustedMeters += legAdjusted;

    let handlingSeconds = 0;
    if (isPickup) {
      const sameRestaurantAsPrevPickup = lastPickupRestaurantId === order.restaurantId;
      if (!sameRestaurantAsPrevPickup) {
        handlingSeconds = etaConfig.pickupHandlingSeconds;
      }
      lastPickupRestaurantId = order.restaurantId;
    } else {
      lastPickupRestaurantId = null;
    }

    cumulativeSeconds += Math.max(0, Math.round(legAdjusted / speedMps + handlingSeconds));

    const stop: RouteStop = {
      orderId: order.orderId,
      stopType: isPickup ? 'PICKUP' : 'DELIVERY',
      restaurantId: order.restaurantId,
      latitude: isPickup ? order.pickupLat : order.deliveryLat,
      longitude: isPickup ? order.pickupLng : order.deliveryLng,
      cumulativeDistanceMeters: cumulativeAdjustedMeters,
      estimatedArrivalSeconds: cumulativeSeconds,
    };
    stops.push(stop);

    if (point === 'DA') {
      deliveryA = stop;
    } else if (point === 'DB') {
      deliveryB = stop;
    }
    currentPoint = point;
  }

  return {
    stops,
    totalDistanceMeters: cumulativeAdjustedMeters,
    totalEtaSeconds: cumulativeSeconds,
    deliveryA: deliveryA!,
    deliveryB: deliveryB!,
  };
}

export function planTwoOrderBatch(
  existingOrder: BatchOrderInput,
  newOrder: BatchOrderInput,
  getDistance: DistanceLookup,
  config: BatchingConfig,
): BatchDecision {
  validateBatchingConfig(config);

  if (!config.enabled) {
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

  if (!existingOrder.isPickedUp && !newOrder.isPickedUp) {
    const pickupSep = Math.max(0, getDistance('PA', 'PB'));
    if (pickupSep > config.maxPickupDistanceMeters) {
      return {
        eligible: false,
        decision: 'PICKUPS_TOO_FAR',
        total_distance_meters: null,
        total_eta_seconds: null,
        max_extra_distance_meters: null,
        max_extra_eta_seconds: null,
        stops: [],
      };
    }
  }

  const soloA = planSingleOrderRoute(existingOrder, getDistance, config.etaConfig, 'A');
  const soloB = planSingleOrderRoute(newOrder, getDistance, config.etaConfig, 'B');
  const permutations = getCandidatePermutations(existingOrder, newOrder);

  interface CandidatePlan {
    key: string;
    totalDistanceMeters: number;
    totalEtaSeconds: number;
    maxExtraDistanceMeters: number;
    maxExtraEtaSeconds: number;
    stops: RouteStop[];
  }

  const validPlans: CandidatePlan[] = [];
  let sawDistExceeded = false;
  let sawEtaExceeded = false;

  for (const seq of permutations) {
    const evaluated = evaluatePermutation(
      seq,
      existingOrder,
      newOrder,
      getDistance,
      config.etaConfig,
    );
    const extraDistA = Math.max(
      0,
      evaluated.deliveryA.cumulativeDistanceMeters - soloA.totalDistanceMeters,
    );
    const extraDistB = Math.max(
      0,
      evaluated.deliveryB.cumulativeDistanceMeters - soloB.totalDistanceMeters,
    );
    const extraEtaA = Math.max(
      0,
      evaluated.deliveryA.estimatedArrivalSeconds - soloA.totalEtaSeconds,
    );
    const extraEtaB = Math.max(
      0,
      evaluated.deliveryB.estimatedArrivalSeconds - soloB.totalEtaSeconds,
    );

    const maxExtraDist = Math.max(extraDistA, extraDistB);
    const maxExtraEta = Math.max(extraEtaA, extraEtaB);

    if (maxExtraDist > config.maxExtraDistanceMeters) {
      sawDistExceeded = true;
      continue;
    }
    if (maxExtraEta > config.maxExtraEtaSeconds) {
      sawEtaExceeded = true;
      continue;
    }

    validPlans.push({
      key: seq.join('>'),
      totalDistanceMeters: evaluated.totalDistanceMeters,
      totalEtaSeconds: evaluated.totalEtaSeconds,
      maxExtraDistanceMeters: maxExtraDist,
      maxExtraEtaSeconds: maxExtraEta,
      stops: evaluated.stops,
    });
  }

  if (validPlans.length === 0) {
    let reason: BatchRejectionReason = 'NO_FEASIBLE_ROUTE';
    if (sawDistExceeded && !sawEtaExceeded) {
      reason = 'CUSTOMER_DETOUR_EXCEEDED';
    } else if (sawEtaExceeded && !sawDistExceeded) {
      reason = 'CUSTOMER_ETA_EXCEEDED';
    } else if (sawDistExceeded) {
      reason = 'CUSTOMER_DETOUR_EXCEEDED';
    }

    return {
      eligible: false,
      decision: reason,
      total_distance_meters: null,
      total_eta_seconds: null,
      max_extra_distance_meters: null,
      max_extra_eta_seconds: null,
      stops: [],
    };
  }

  validPlans.sort((a, b) => {
    if (a.totalEtaSeconds !== b.totalEtaSeconds) {
      return a.totalEtaSeconds - b.totalEtaSeconds;
    }
    if (a.maxExtraDistanceMeters !== b.maxExtraDistanceMeters) {
      return a.maxExtraDistanceMeters - b.maxExtraDistanceMeters;
    }
    if (a.totalDistanceMeters !== b.totalDistanceMeters) {
      return a.totalDistanceMeters - b.totalDistanceMeters;
    }
    return a.key.localeCompare(b.key);
  });

  const best = validPlans[0]!;
  return {
    eligible: true,
    decision: 'COMPATIBLE',
    total_distance_meters: best.totalDistanceMeters,
    total_eta_seconds: best.totalEtaSeconds,
    max_extra_distance_meters: best.maxExtraDistanceMeters,
    max_extra_eta_seconds: best.maxExtraEtaSeconds,
    stops: best.stops,
  };
}

export function reconstructAcceptedRoute(
  orders: BatchOrderInput[],
  getDistance: DistanceLookup,
  etaConfig: EtaConfig,
): RouteStop[] {
  if (orders.length === 0) {
    return [];
  }
  if (orders.length === 1) {
    return planSingleOrderRoute(orders[0]!, getDistance, etaConfig, 'A').stops;
  }
  if (orders.length === 2) {
    const [orderA, orderB] = orders as [BatchOrderInput, BatchOrderInput];
    const permutations = getCandidatePermutations(orderA, orderB);
    let best: {
      key: string;
      totalEtaSeconds: number;
      totalDistanceMeters: number;
      stops: RouteStop[];
    } | null = null;

    for (const seq of permutations) {
      const evaluated = evaluatePermutation(seq, orderA, orderB, getDistance, etaConfig);
      const key = seq.join('>');
      if (
        !best ||
        evaluated.totalEtaSeconds < best.totalEtaSeconds ||
        (evaluated.totalEtaSeconds === best.totalEtaSeconds &&
          evaluated.totalDistanceMeters < best.totalDistanceMeters) ||
        (evaluated.totalEtaSeconds === best.totalEtaSeconds &&
          evaluated.totalDistanceMeters === best.totalDistanceMeters &&
          key.localeCompare(best.key) < 0)
      ) {
        best = {
          key,
          totalEtaSeconds: evaluated.totalEtaSeconds,
          totalDistanceMeters: evaluated.totalDistanceMeters,
          stops: evaluated.stops,
        };
      }
    }
    return best ? best.stops : [];
  }

  throw new Error('Route reconstruction supports at most 2 active orders');
}
