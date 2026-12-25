import type { OrderStatus } from '../orders/orders.types.js';
import type { DelayClassification } from './support.types.js';

export interface DelayEvidenceInput {
  status: OrderStatus;
  payment_status: string;
  created_at: Date;
  paid_at: Date | null;
  accepted_at: Date | null;
  ready_at: Date | null;
  assigned_at: Date | null;
  picked_up_at: Date | null;
  assigned_rider_id: string | null;
  rider_online: boolean;
  expired_offers_count: number;
  now: Date;
}

const THRESHOLDS_MS = {
  ACCEPTANCE: 3 * 60 * 1000,
  PREPARATION: 15 * 60 * 1000,
  ASSIGNMENT: 2 * 60 * 1000,
  PICKUP: 5 * 60 * 1000,
};

export function classifyOrderDelay(input: DelayEvidenceInput): DelayClassification {
  const nowMs = input.now.getTime();

  if (input.status === 'DELIVERED' || input.status === 'CANCELLED') {
    return {
      delay_reason: 'NO_DELAY',
      explanation: `Order is already ${input.status.toLowerCase()}.`,
      evidence: { status: input.status },
    };
  }

  if (input.payment_status !== 'SUCCEEDED') {
    return {
      delay_reason: 'PAYMENT_PENDING',
      explanation: 'Order is awaiting successful payment confirmation.',
      evidence: { payment_status: input.payment_status },
    };
  }

  if (input.status === 'PLACED') {
    if (!input.paid_at) {
      return {
        delay_reason: 'UNKNOWN',
        explanation: 'Payment confirmation timestamp is unavailable.',
        evidence: { status: input.status },
      };
    }
    const waitMs = nowMs - input.paid_at.getTime();
    if (waitMs > THRESHOLDS_MS.ACCEPTANCE) {
      return {
        delay_reason: 'RESTAURANT_ACCEPTANCE_DELAY',
        explanation: 'The restaurant has not accepted the order yet.',
        evidence: { wait_seconds: Math.round(waitMs / 1000) },
      };
    }
    return {
      delay_reason: 'NO_DELAY',
      explanation: 'Order was recently paid and is awaiting restaurant acceptance.',
      evidence: { wait_seconds: Math.round(waitMs / 1000) },
    };
  }

  if (input.status === 'ACCEPTED') {
    if (!input.accepted_at) {
      return {
        delay_reason: 'UNKNOWN',
        explanation: 'Restaurant acceptance timestamp is unavailable.',
        evidence: { status: input.status },
      };
    }
    const prepMs = nowMs - input.accepted_at.getTime();
    if (prepMs > THRESHOLDS_MS.PREPARATION) {
      return {
        delay_reason: 'RESTAURANT_PREPARATION_DELAY',
        explanation: 'The restaurant is taking longer than usual to prepare your food.',
        evidence: { prep_seconds: Math.round(prepMs / 1000) },
      };
    }
    return {
      delay_reason: 'NO_DELAY',
      explanation: 'The restaurant is currently preparing your order.',
      evidence: { prep_seconds: Math.round(prepMs / 1000) },
    };
  }

  if (input.status === 'READY' && !input.assigned_rider_id) {
    if (!input.ready_at) {
      return {
        delay_reason: 'UNKNOWN',
        explanation: 'Order ready timestamp is unavailable.',
        evidence: { status: input.status },
      };
    }
    const waitMs = nowMs - input.ready_at.getTime();
    if (input.expired_offers_count > 0) {
      return {
        delay_reason: 'OFFER_EXPIRED',
        explanation: 'Previous rider offers expired; we are assigning another nearby rider.',
        evidence: {
          expired_offers_count: input.expired_offers_count,
          wait_seconds: Math.round(waitMs / 1000),
        },
      };
    }
    if (waitMs > THRESHOLDS_MS.ASSIGNMENT) {
      return {
        delay_reason: 'RIDER_ASSIGNMENT_DELAY',
        explanation: 'We are still looking for an available nearby rider.',
        evidence: { wait_seconds: Math.round(waitMs / 1000) },
      };
    }
    return {
      delay_reason: 'NO_DELAY',
      explanation: 'Food is ready and a rider is being assigned.',
      evidence: { wait_seconds: Math.round(waitMs / 1000) },
    };
  }

  if (input.assigned_rider_id && !input.rider_online) {
    return {
      delay_reason: 'RIDER_OFFLINE',
      explanation: 'The assigned rider has not sent a location update in the last 60 seconds.',
      evidence: { rider_online: false },
    };
  }

  if (input.status === 'READY' && input.assigned_rider_id) {
    if (!input.assigned_at) {
      return {
        delay_reason: 'UNKNOWN',
        explanation: 'Rider assignment timestamp is unavailable.',
        evidence: { status: input.status },
      };
    }
    const pickupWaitMs = nowMs - input.assigned_at.getTime();
    if (pickupWaitMs > THRESHOLDS_MS.PICKUP) {
      return {
        delay_reason: 'PICKUP_DELAY',
        explanation: 'The assigned rider has not picked up the order from the restaurant yet.',
        evidence: { pickup_wait_seconds: Math.round(pickupWaitMs / 1000) },
      };
    }
  }

  return {
    delay_reason: 'NO_DELAY',
    explanation:
      input.status === 'PICKED_UP'
        ? 'Your rider has picked up the order.'
        : 'Your order is progressing normally.',
    evidence: { status: input.status, rider_online: input.rider_online },
  };
}
