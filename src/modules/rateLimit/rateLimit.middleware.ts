import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import type { Env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { consumeRateLimitToken } from './rateLimit.repository.js';
import type { RateLimitPolicy, RateLimitPolicyName } from './rateLimit.types.js';

export function resolveRateLimitPolicy(config: Env, name: RateLimitPolicyName): RateLimitPolicy {
  if (name === 'support_ask') {
    return {
      name,
      maxRequests: config.RATE_LIMIT_SUPPORT_MAX,
      windowSeconds: config.RATE_LIMIT_SUPPORT_WINDOW_SECONDS,
    };
  }
  if (name === 'auth_me') {
    return {
      name,
      maxRequests: config.RATE_LIMIT_PROFILE_MAX,
      windowSeconds: config.RATE_LIMIT_PROFILE_WINDOW_SECONDS,
    };
  }
  return {
    name,
    maxRequests: config.RATE_LIMIT_ORDER_CREATE_MAX,
    windowSeconds: config.RATE_LIMIT_ORDER_CREATE_WINDOW_SECONDS,
  };
}

export function rateLimitByActor(config: Env, pool: Pool, policyName: RateLimitPolicyName) {
  const policy = resolveRateLimitPolicy(config, policyName);

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!config.RATE_LIMIT_ENABLED) {
      next();
      return;
    }

    const actorId = req.auth?.actorId;
    if (!actorId) {
      next();
      return;
    }

    try {
      const decision = await consumeRateLimitToken(pool, actorId, policy);
      res.setHeader('X-RateLimit-Limit', String(decision.limit));
      res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
      res.setHeader('X-RateLimit-Reset', String(decision.resetEpochSeconds));

      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        res.setHeader('Cache-Control', 'no-store');
        res.status(429).json({
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many requests. Please try again later.',
            request_id: req.requestId ?? 'unknown',
            details: {
              limit: decision.limit,
              remaining: 0,
              retry_after_seconds: decision.retryAfterSeconds,
            },
          },
        });
        return;
      }

      next();
    } catch {
      next(
        new AppError({
          statusCode: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Rate limiting service is temporarily unavailable.',
        }),
      );
    }
  };
}
