import { createHmac, timingSafeEqual } from 'node:crypto';
import { UnauthorizedError } from '../../lib/errors.js';

export function verifyWebhookSignature(params: {
  secret: string | undefined;
  signatureHeader: string | undefined;
  rawBody: Buffer | undefined;
  toleranceSeconds: number;
  nowSeconds?: number;
}): void {
  const { secret, signatureHeader, rawBody, toleranceSeconds } = params;
  if (!secret) {
    throw new UnauthorizedError('Payment webhook secret is not configured.');
  }
  if (!signatureHeader) {
    throw new UnauthorizedError('Missing X-Signature header.');
  }
  if (!rawBody) {
    throw new UnauthorizedError('Missing raw request body.');
  }

  const parts = signatureHeader.split(',').map((p) => p.trim());
  let timestampStr: string | undefined;
  let v1Hex: string | undefined;

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      throw new UnauthorizedError('Invalid X-Signature header format.');
    }
    const key = part.slice(0, eqIdx);
    const val = part.slice(eqIdx + 1);
    if (key === 't') {
      if (timestampStr !== undefined) {
        throw new UnauthorizedError('Duplicate timestamp in X-Signature.');
      }
      timestampStr = val;
    } else if (key === 'v1') {
      if (v1Hex !== undefined) {
        throw new UnauthorizedError('Duplicate v1 signature in X-Signature.');
      }
      v1Hex = val;
    }
  }

  if (!timestampStr || !v1Hex || !/^\d+$/.test(timestampStr)) {
    throw new UnauthorizedError('Invalid X-Signature timestamp or signature.');
  }
  if (!/^[0-9a-f]{64}$/i.test(v1Hex)) {
    throw new UnauthorizedError('Invalid X-Signature hex digest.');
  }

  const timestamp = Number(timestampStr);
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    throw new UnauthorizedError('Webhook timestamp is outside allowed tolerance.');
  }

  const signedPayload = Buffer.concat([Buffer.from(`${timestampStr}.`, 'utf8'), rawBody]);
  const expectedDigest = createHmac('sha256', secret).update(signedPayload).digest();
  const providedDigest = Buffer.from(v1Hex, 'hex');

  if (
    expectedDigest.length !== providedDigest.length ||
    !timingSafeEqual(expectedDigest, providedDigest)
  ) {
    throw new UnauthorizedError('Invalid webhook signature.');
  }
}
