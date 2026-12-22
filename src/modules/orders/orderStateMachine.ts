import { ConflictError, ForbiddenError } from '../../lib/errors.js';
import type { ActorRole } from '../auth/auth.types.js';
import type { OrderStatus, PaymentStatus } from './orders.types.js';

const LEGAL_NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export interface TransitionContext {
  currentStatus: OrderStatus;
  targetStatus: OrderStatus;
  paymentStatus: PaymentStatus;
  actorRole: ActorRole;
  isOwningCustomer: boolean;
  isOwningRestaurant: boolean;
  isAssignedRider: boolean;
}

export function validateOrderTransition(ctx: TransitionContext): void {
  const {
    currentStatus,
    targetStatus,
    paymentStatus,
    actorRole,
    isOwningCustomer,
    isOwningRestaurant,
    isAssignedRider,
  } = ctx;

  if (!LEGAL_NEXT[currentStatus].includes(targetStatus)) {
    throw new ConflictError(
      'INVALID_STATE_TRANSITION',
      `Cannot transition order from ${currentStatus} to ${targetStatus}.`,
    );
  }

  if (targetStatus === 'ACCEPTED') {
    if (actorRole !== 'RESTAURANT' || !isOwningRestaurant) {
      throw new ForbiddenError('Only the owning restaurant can accept this order.');
    }
    if (paymentStatus !== 'SUCCEEDED') {
      throw new ConflictError(
        'PAYMENT_REQUIRED',
        'Order cannot be accepted before payment succeeds.',
      );
    }
    return;
  }

  if (targetStatus === 'READY') {
    if (actorRole !== 'RESTAURANT' || !isOwningRestaurant) {
      throw new ForbiddenError('Only the owning restaurant can mark this order ready.');
    }
    return;
  }

  if (targetStatus === 'PICKED_UP' || targetStatus === 'DELIVERED') {
    if (actorRole !== 'RIDER' || !isAssignedRider) {
      throw new ForbiddenError('Only the assigned rider can perform this transition.');
    }
    return;
  }

  if (targetStatus === 'CANCELLED') {
    if (actorRole === 'ADMIN') {
      return;
    }
    if (actorRole === 'CUSTOMER' && isOwningCustomer && currentStatus === 'PLACED') {
      return;
    }
    if (
      actorRole === 'RESTAURANT' &&
      isOwningRestaurant &&
      (currentStatus === 'PLACED' || currentStatus === 'ACCEPTED')
    ) {
      return;
    }
    throw new ForbiddenError('You are not authorized to cancel this order in its current state.');
  }
}
