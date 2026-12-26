import { describe, it, expect, vi } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { resolveRateLimitPolicy } from '../src/modules/rateLimit/rateLimit.middleware.js';
import { consumeRateLimitToken } from '../src/modules/rateLimit/rateLimit.repository.js';

describe('rateLimit unit tests', () => {
  it('resolves valid policy configurations and rejects invalid env values', () => {
    const cfg = parseEnv({
      RATE_LIMIT_ENABLED: 'true',
      RATE_LIMIT_SUPPORT_MAX: '15',
      RATE_LIMIT_SUPPORT_WINDOW_SECONDS: '30',
    });
    expect(resolveRateLimitPolicy(cfg, 'support_ask')).toEqual({
      name: 'support_ask',
      maxRequests: 15,
      windowSeconds: 30,
    });

    expect(() => parseEnv({ RATE_LIMIT_SUPPORT_MAX: '0' })).toThrow();
    expect(() => parseEnv({ RATE_LIMIT_PROFILE_WINDOW_SECONDS: '-5' })).toThrow();
    expect(() => parseEnv({ RATE_LIMIT_ENABLED: 'maybe' })).toThrow();
  });

  it('computes allowed, remaining, and retryAfterSeconds accurately', async () => {
    const mockPool = {
      query: vi
        .fn()
        .mockResolvedValueOnce({
          rows: [{ request_count: 1, reset_epoch: 1700000060, retry_after_seconds: 60 }],
        })
        .mockResolvedValueOnce({
          rows: [{ request_count: 10, reset_epoch: 1700000060, retry_after_seconds: 42 }],
        })
        .mockResolvedValueOnce({
          rows: [{ request_count: 11, reset_epoch: 1700000060, retry_after_seconds: 42 }],
        }),
    };
    const policy = { name: 'auth_me' as const, maxRequests: 10, windowSeconds: 60 };

    const r1 = await consumeRateLimitToken(mockPool as never, 'actor-1', policy);
    expect(r1).toEqual({
      allowed: true,
      limit: 10,
      remaining: 9,
      resetEpochSeconds: 1700000060,
      retryAfterSeconds: 0,
    });

    const r10 = await consumeRateLimitToken(mockPool as never, 'actor-1', policy);
    expect(r10).toEqual({
      allowed: true,
      limit: 10,
      remaining: 0,
      resetEpochSeconds: 1700000060,
      retryAfterSeconds: 0,
    });

    const r11 = await consumeRateLimitToken(mockPool as never, 'actor-1', policy);
    expect(r11).toEqual({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetEpochSeconds: 1700000060,
      retryAfterSeconds: 42,
    });
  });
});
