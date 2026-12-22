import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../src/lib/errors.js';
import { validateOrderTransition } from '../src/modules/orders/orderStateMachine.js';
import { verifyWebhookSignature } from '../src/modules/payments/payments.signature.js';

describe('Order State Machine Unit Tests', () => {
  it('allows legal transitions for authorized actors', () => {
    expect(() =>
      validateOrderTransition({
        currentStatus: 'PLACED',
        targetStatus: 'ACCEPTED',
        paymentStatus: 'SUCCEEDED',
        actorRole: 'RESTAURANT',
        isOwningCustomer: false,
        isOwningRestaurant: true,
        isAssignedRider: false,
      }),
    ).not.toThrow();

    expect(() =>
      validateOrderTransition({
        currentStatus: 'READY',
        targetStatus: 'PICKED_UP',
        paymentStatus: 'SUCCEEDED',
        actorRole: 'RIDER',
        isOwningCustomer: false,
        isOwningRestaurant: false,
        isAssignedRider: true,
      }),
    ).not.toThrow();
  });

  it('rejects unpaid acceptance, skipped transitions, and unauthorized cancellations', () => {
    expect(() =>
      validateOrderTransition({
        currentStatus: 'PLACED',
        targetStatus: 'ACCEPTED',
        paymentStatus: 'PENDING',
        actorRole: 'RESTAURANT',
        isOwningCustomer: false,
        isOwningRestaurant: true,
        isAssignedRider: false,
      }),
    ).toThrow(ConflictError);

    expect(() =>
      validateOrderTransition({
        currentStatus: 'PLACED',
        targetStatus: 'READY',
        paymentStatus: 'SUCCEEDED',
        actorRole: 'RESTAURANT',
        isOwningCustomer: false,
        isOwningRestaurant: true,
        isAssignedRider: false,
      }),
    ).toThrow(ConflictError);

    expect(() =>
      validateOrderTransition({
        currentStatus: 'ACCEPTED',
        targetStatus: 'CANCELLED',
        paymentStatus: 'SUCCEEDED',
        actorRole: 'CUSTOMER',
        isOwningCustomer: true,
        isOwningRestaurant: false,
        isAssignedRider: false,
      }),
    ).toThrow(ForbiddenError);
  });
});

describe('Payment Webhook Signature Unit Tests', () => {
  const secret = 'test-webhook-secret-32-chars-minimum';

  it('verifies valid raw-body HMAC-SHA256 signature', () => {
    const now = 1_700_000_000;
    const rawBody = Buffer.from('{"id":"evt_1","type":"payment.succeeded"}', 'utf8');
    const sig = createHmac('sha256', secret)
      .update(`${now}.${rawBody.toString('utf8')}`)
      .digest('hex');

    expect(() =>
      verifyWebhookSignature({
        secret,
        signatureHeader: `t=${now},v1=${sig}`,
        rawBody,
        toleranceSeconds: 300,
        nowSeconds: now + 10,
      }),
    ).not.toThrow();
  });

  it('rejects stale timestamps, tampered bodies, and duplicate fields', () => {
    const now = 1_700_000_000;
    const rawBody = Buffer.from('{"id":"evt_1"}', 'utf8');
    const sig = createHmac('sha256', secret)
      .update(`${now}.${rawBody.toString('utf8')}`)
      .digest('hex');

    expect(() =>
      verifyWebhookSignature({
        secret,
        signatureHeader: `t=${now},v1=${sig}`,
        rawBody,
        toleranceSeconds: 300,
        nowSeconds: now + 500,
      }),
    ).toThrow(UnauthorizedError);

    expect(() =>
      verifyWebhookSignature({
        secret,
        signatureHeader: `t=${now},v1=${sig}`,
        rawBody: Buffer.from('{"id":"evt_2"}', 'utf8'),
        toleranceSeconds: 300,
        nowSeconds: now,
      }),
    ).toThrow(UnauthorizedError);

    expect(() =>
      verifyWebhookSignature({
        secret,
        signatureHeader: `t=${now},t=${now},v1=${sig}`,
        rawBody,
        toleranceSeconds: 300,
        nowSeconds: now,
      }),
    ).toThrow(UnauthorizedError);
  });
});
