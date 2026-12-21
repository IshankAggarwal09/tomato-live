import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { Env } from '../../config/env.js';
import { UnauthorizedError } from '../../lib/errors.js';
import { ACTOR_ROLES, type ActorRole, type JwtClaims } from './auth.types.js';

const ALLOWED_ALG = 'HS256';

function getSecretKey(config: Env): Uint8Array {
  if (!config.JWT_SECRET || config.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters');
  }
  return new TextEncoder().encode(config.JWT_SECRET);
}

export async function signAccessToken(
  config: Env,
  payload: { actorId: string; role: ActorRole; expiresIn?: string },
): Promise<string> {
  const key = getSecretKey(config);
  return new SignJWT({ role: payload.role })
    .setProtectedHeader({ alg: ALLOWED_ALG, typ: 'JWT' })
    .setSubject(payload.actorId)
    .setIssuer(config.JWT_ISSUER)
    .setAudience(config.JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(payload.expiresIn ?? config.JWT_EXPIRES_IN)
    .setJti(randomUUID())
    .sign(key);
}

export async function verifyAccessToken(config: Env, token: string): Promise<JwtClaims> {
  const key = getSecretKey(config);
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: [ALLOWED_ALG],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
    });

    if (
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0 ||
      typeof payload.role !== 'string' ||
      !ACTOR_ROLES.includes(payload.role as ActorRole) ||
      typeof payload.jti !== 'string' ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      throw new UnauthorizedError('Invalid authentication claims.');
    }

    return {
      sub: payload.sub,
      role: payload.role as ActorRole,
      iss: config.JWT_ISSUER,
      aud: config.JWT_AUDIENCE,
      iat: payload.iat,
      exp: payload.exp,
      jti: payload.jti,
    };
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      throw err;
    }
    throw new UnauthorizedError('Invalid or expired access token.');
  }
}
