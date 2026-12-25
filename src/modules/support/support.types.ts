import type { OrderStatus } from '../orders/orders.types.js';

export type DelayReason =
  | 'PAYMENT_PENDING'
  | 'RESTAURANT_ACCEPTANCE_DELAY'
  | 'RESTAURANT_PREPARATION_DELAY'
  | 'RIDER_ASSIGNMENT_DELAY'
  | 'OFFER_EXPIRED'
  | 'RIDER_OFFLINE'
  | 'PICKUP_DELAY'
  | 'NO_DELAY'
  | 'UNKNOWN';

export type SupportMode = 'ai' | 'fallback';

export type SupportToolName =
  'get_order_status' | 'get_rider_tracking' | 'get_order_timeline' | 'classify_delay_reason';

export interface DelayClassification {
  delay_reason: DelayReason;
  explanation: string;
  evidence: Record<string, unknown>;
}

export interface SupportAskResponse {
  order_id: string;
  answer: string;
  status: OrderStatus;
  eta_seconds: number | null;
  delay_reason: DelayReason;
  tools_used: SupportToolName[];
  mode: SupportMode;
  evidence?: Record<string, unknown>;
}
