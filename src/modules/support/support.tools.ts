import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { calculateEta } from '../tracking/eta.service.js';
import { fetchTrackingSnapshot } from '../tracking/tracking.repository.js';
import { classifyOrderDelay } from './delayClassifier.js';
import { fetchSupportOrderRecord, fetchSupportOrderTimeline } from './support.repository.js';
import type { DelayClassification, SupportToolName } from './support.types.js';
import { emptyToolArgsSchema } from './support.validation.js';

export const ALLOWED_SUPPORT_TOOLS = new Set<SupportToolName>([
  'get_order_status',
  'get_rider_tracking',
  'get_order_timeline',
  'classify_delay_reason',
]);

export interface ExecutedToolResults {
  orderStatus?: {
    status: string;
    payment_status: string;
    rider_assigned: boolean;
    created_at: string;
  };
  tracking?: {
    eta_seconds: number | null;
    eta_minutes: number | null;
    distance_meters: number | null;
    rider_online: boolean;
  };
  timeline?: Array<{
    event_type: string;
    order_version: number;
    created_at: string;
  }>;
  delay?: DelayClassification;
}

export async function executeSupportTool(
  toolName: string,
  rawArgs: unknown,
  orderId: string,
  pool: Pool,
  config: Env,
): Promise<{ name: SupportToolName; result: Record<string, unknown> }> {
  if (!ALLOWED_SUPPORT_TOOLS.has(toolName as SupportToolName)) {
    throw new Error(`Unknown or disallowed tool: ${toolName}`);
  }
  emptyToolArgsSchema.parse(rawArgs ?? {});
  const name = toolName as SupportToolName;

  if (name === 'get_order_status') {
    const rec = await fetchSupportOrderRecord(pool, orderId);
    if (!rec) throw new Error('Order not found');
    return {
      name,
      result: {
        status: rec.status,
        payment_status: rec.payment_status,
        rider_assigned: Boolean(rec.assigned_rider_id),
        created_at: rec.created_at.toISOString(),
      },
    };
  }

  if (name === 'get_rider_tracking') {
    const snap = await fetchTrackingSnapshot(pool, orderId);
    if (!snap) throw new Error('Order not found');
    const eta = calculateEta(
      {
        status: snap.status,
        hasAssignedRider: Boolean(snap.assigned_rider_id),
        riderOnline: snap.rider_online,
        riderToRestaurantMeters: snap.rider_to_restaurant_meters,
        restaurantToDeliveryMeters: snap.restaurant_to_delivery_meters,
        riderToDeliveryMeters: snap.rider_to_delivery_meters,
      },
      {
        avgSpeedKmh: config.ETA_AVG_SPEED_KMH,
        roadFactor: config.ETA_ROAD_FACTOR,
        pickupHandlingSeconds: config.ETA_PICKUP_HANDLING_SECONDS,
      },
    );
    return {
      name,
      result: {
        eta_seconds: eta.eta_seconds,
        eta_minutes: eta.eta_minutes,
        distance_meters: eta.distance_meters,
        rider_online: snap.assigned_rider_id ? snap.rider_online : false,
      },
    };
  }

  if (name === 'get_order_timeline') {
    const events = await fetchSupportOrderTimeline(pool, orderId);
    return {
      name,
      result: {
        events: events.map((e) => ({
          event_type: e.event_type,
          order_version: e.order_version,
          created_at: e.created_at.toISOString(),
        })),
      },
    };
  }

  const rec = await fetchSupportOrderRecord(pool, orderId);
  if (!rec) throw new Error('Order not found');
  const delay = classifyOrderDelay({
    status: rec.status,
    payment_status: rec.payment_status,
    created_at: rec.created_at,
    paid_at: rec.paid_at,
    accepted_at: rec.accepted_at,
    ready_at: rec.ready_at,
    assigned_at: rec.assigned_at,
    picked_up_at: rec.picked_up_at,
    assigned_rider_id: rec.assigned_rider_id,
    rider_online: rec.rider_online,
    expired_offers_count: rec.expired_offers_count,
    now: rec.db_now,
  });
  return {
    name,
    result: {
      delay_reason: delay.delay_reason,
      explanation: delay.explanation,
      evidence: delay.evidence,
    },
  };
}
