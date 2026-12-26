import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

describe('Environment configuration', () => {
  it('applies sensible defaults when variables are omitted', () => {
    const parsed = parseEnv({});
    expect(parsed).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      HOST: '0.0.0.0',
      LOG_LEVEL: 'info',
      CORS_ORIGIN: 'http://localhost:3000',
      BODY_LIMIT: '1mb',
      DB_POOL_MAX: 10,
      DB_CONNECTION_TIMEOUT_MS: 5000,
      DB_IDLE_TIMEOUT_MS: 30000,
      DB_SSL: 'false',
      JWT_ISSUER: 'tomato-live',
      JWT_AUDIENCE: 'tomato-live-api',
      JWT_EXPIRES_IN: '2h',
      ENABLE_EVAL: false,
      PAYMENT_WEBHOOK_TOLERANCE_SECONDS: 300,
      DISPATCH_RADIUS_METERS: 5000,
      DISPATCH_POLL_INTERVAL_MS: 500,
      DISPATCH_BATCH_SIZE: 10,
      DISPATCH_RETRY_BACKOFF_MS: 3000,
      TRACKING_POLL_INTERVAL_MS: 2000,
      TRACKING_MAX_STREAM_MS: 240000,
      ETA_AVG_SPEED_KMH: 20,
      ETA_ROAD_FACTOR: 1.3,
      ETA_PICKUP_HANDLING_SECONDS: 120,
      BATCHING_ENABLED: true,
      BATCHING_MAX_PICKUP_DISTANCE_METERS: 1500,
      BATCHING_MAX_EXTRA_DISTANCE_METERS: 1500,
      BATCHING_MAX_EXTRA_ETA_SECONDS: 300,
      SURGE_ENABLED: true,
      SURGE_ZONE_RADIUS_METERS: 5000,
      SURGE_BUSY_RATIO: 1,
      SURGE_HIGH_RATIO: 2,
      SURGE_CRITICAL_RATIO: 4,
      SURGE_HIGH_RADIUS_MULTIPLIER: 1.25,
      SURGE_CRITICAL_RADIUS_MULTIPLIER: 1.5,
      SURGE_MAX_RADIUS_METERS: 7500,
      SURGE_BUSY_RETRY_CAP_MS: 10000,
      SURGE_HIGH_RETRY_CAP_MS: 5000,
      SURGE_CRITICAL_RETRY_CAP_MS: 3000,
      GROQ_MODEL: 'openai/gpt-oss-20b',
      AI_SUPPORT_ENABLED: true,
      AI_SUPPORT_TIMEOUT_MS: 5000,
      RATE_LIMIT_ENABLED: true,
      RATE_LIMIT_SUPPORT_MAX: 10,
      RATE_LIMIT_SUPPORT_WINDOW_SECONDS: 60,
      RATE_LIMIT_PROFILE_MAX: 10,
      RATE_LIMIT_PROFILE_WINDOW_SECONDS: 60,
      RATE_LIMIT_ORDER_CREATE_MAX: 600,
      RATE_LIMIT_ORDER_CREATE_WINDOW_SECONDS: 60,
    });
  });

  it('parses valid overrides', () => {
    const parsed = parseEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      HOST: '127.0.0.1',
      LOG_LEVEL: 'warn',
      CORS_ORIGIN: 'https://example.com',
      BODY_LIMIT: '512kb',
      DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      JWT_SECRET: 'a-very-secure-production-secret-at-least-32-chars',
    });
    expect(parsed.PORT).toBe(8080);
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.BODY_LIMIT).toBe('512kb');
  });

  it('rejects invalid PORT values', () => {
    expect(() => parseEnv({ PORT: '99999' })).toThrow(/Invalid environment configuration/);
    expect(() => parseEnv({ PORT: 'abc' })).toThrow(/Invalid environment configuration/);
  });

  it('rejects invalid BODY_LIMIT format', () => {
    expect(() => parseEnv({ BODY_LIMIT: '10gigabytes' })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it('requires DATABASE_URL and JWT_SECRET in production', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(
      /DATABASE_URL is required in production/,
    );
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@host:5432/db',
      }),
    ).toThrow(/JWT_SECRET is required in production/);
  });
});
