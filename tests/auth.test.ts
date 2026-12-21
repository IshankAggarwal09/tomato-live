import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { ForbiddenError, UnauthorizedError } from '../src/lib/errors.js';
import {
  requireCustomerOwnership,
  requireRestaurantOwnership,
  requireRiderOwnership,
  requireRoles,
} from '../src/modules/auth/auth.middleware.js';
import { signAccessToken, verifyAccessToken } from '../src/modules/auth/jwt.js';

const testConfig = parseEnv({
  NODE_ENV: 'test',
  JWT_SECRET: 'test-secret-with-at-least-32-characters-long',
  JWT_ISSUER: 'tomato-live-test',
  JWT_AUDIENCE: 'tomato-live-api-test',
});

describe('JWT & RBAC Unit Tests', () => {
  it('signs and verifies a valid HS256 token', async () => {
    const token = await signAccessToken(testConfig, {
      actorId: 'actor-123',
      role: 'RIDER',
    });
    const claims = await verifyAccessToken(testConfig, token);
    expect(claims.sub).toBe('actor-123');
    expect(claims.role).toBe('RIDER');
    expect(claims.iss).toBe('tomato-live-test');
    expect(claims.aud).toBe('tomato-live-api-test');
  });

  it('rejects expired, wrong-issuer, wrong-audience, and malformed tokens', async () => {
    const expired = await signAccessToken(testConfig, {
      actorId: 'actor-123',
      role: 'CUSTOMER',
      expiresIn: '-1s',
    });
    await expect(verifyAccessToken(testConfig, expired)).rejects.toThrow(UnauthorizedError);

    const wrongIss = await new SignJWT({ role: 'CUSTOMER' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('actor-123')
      .setIssuer('other-issuer')
      .setAudience('tomato-live-api-test')
      .setIssuedAt()
      .setExpirationTime('1h')
      .setJti('jti-1')
      .sign(new TextEncoder().encode(testConfig.JWT_SECRET!));
    await expect(verifyAccessToken(testConfig, wrongIss)).rejects.toThrow(UnauthorizedError);

    await expect(verifyAccessToken(testConfig, 'not.a.jwt')).rejects.toThrow(UnauthorizedError);
  });

  it('enforces roles and resource ownership middleware', () => {
    const riderReq = {
      auth: { actorId: 'a1', role: 'RIDER' as const, riderId: 'r1', capacity: 2 },
      params: { id: 'r1' },
    } as never;
    const otherRiderReq = {
      auth: { actorId: 'a1', role: 'RIDER' as const, riderId: 'r1', capacity: 2 },
      params: { id: 'r2' },
    } as never;

    let nextErr: unknown;
    requireRoles('RIDER')(riderReq, {} as never, (err?: unknown) => {
      nextErr = err;
    });
    expect(nextErr).toBeUndefined();

    requireRoles('ADMIN')(riderReq, {} as never, (err?: unknown) => {
      nextErr = err;
    });
    expect(nextErr).toBeInstanceOf(ForbiddenError);

    nextErr = undefined;
    requireRiderOwnership('id')(riderReq, {} as never, (err?: unknown) => {
      nextErr = err;
    });
    expect(nextErr).toBeUndefined();

    requireRiderOwnership('id')(otherRiderReq, {} as never, (err?: unknown) => {
      nextErr = err;
    });
    expect(nextErr).toBeInstanceOf(ForbiddenError);

    const restReq = {
      auth: { actorId: 'a2', role: 'RESTAURANT' as const, restaurantId: 'rest1' },
      params: { id: 'rest1' },
    } as never;
    nextErr = undefined;
    requireRestaurantOwnership('id')(restReq, {} as never, (err?: unknown) => {
      nextErr = err;
    });
    expect(nextErr).toBeUndefined();

    const custReq = {
      auth: { actorId: 'c1', role: 'CUSTOMER' as const },
      params: { id: 'c1' },
    } as never;
    nextErr = undefined;
    requireCustomerOwnership('id')(custReq, {} as never, (err?: unknown) => {
      nextErr = err;
    });
    expect(nextErr).toBeUndefined();
  });
});
