import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().trim().min(1).default('0.0.0.0'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:3000'),
    BODY_LIMIT: z
      .string()
      .trim()
      .regex(/^\d+(b|kb|mb)$/i, 'BODY_LIMIT must be a valid size like 100kb or 1mb')
      .default('1mb'),

    DATABASE_URL: z.string().url().optional(),
    DIRECT_DATABASE_URL: z.string().url().optional(),
    TEST_DATABASE_URL: z.string().url().optional(),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),
    DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
    DB_SSL: z.enum(['true', 'false', 'require']).default('false'),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters').optional(),
    JWT_ISSUER: z.string().trim().min(1).default('tomato-live'),
    JWT_AUDIENCE: z.string().trim().min(1).default('tomato-live-api'),
    JWT_EXPIRES_IN: z.string().trim().min(1).default('2h'),
    ENABLE_EVAL: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16).optional(),
    PAYMENT_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),

    DISPATCH_RADIUS_METERS: z.coerce.number().int().min(100).max(50000).default(5000),
    DISPATCH_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(500),
    DISPATCH_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
    DISPATCH_RETRY_BACKOFF_MS: z.coerce.number().int().min(100).max(60000).default(3000),

    TRACKING_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(10000).default(2000),
    TRACKING_MAX_STREAM_MS: z.coerce.number().int().min(1000).max(300000).default(240000),
    ETA_AVG_SPEED_KMH: z.coerce.number().positive().max(120).default(20),
    ETA_ROAD_FACTOR: z.coerce.number().min(1).max(3).default(1.3),
    ETA_PICKUP_HANDLING_SECONDS: z.coerce.number().int().min(0).max(1800).default(120),

    BATCHING_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    BATCHING_MAX_PICKUP_DISTANCE_METERS: z.coerce.number().int().min(0).max(50000).default(1500),
    BATCHING_MAX_EXTRA_DISTANCE_METERS: z.coerce.number().int().min(0).max(50000).default(1500),
    BATCHING_MAX_EXTRA_ETA_SECONDS: z.coerce.number().int().min(0).max(7200).default(300),

    SURGE_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    SURGE_ZONE_RADIUS_METERS: z.coerce.number().int().min(100).max(50000).default(5000),
    SURGE_BUSY_RATIO: z.coerce.number().positive().max(100).default(1),
    SURGE_HIGH_RATIO: z.coerce.number().positive().max(100).default(2),
    SURGE_CRITICAL_RATIO: z.coerce.number().positive().max(100).default(4),
    SURGE_HIGH_RADIUS_MULTIPLIER: z.coerce.number().min(1).max(5).default(1.25),
    SURGE_CRITICAL_RADIUS_MULTIPLIER: z.coerce.number().min(1).max(5).default(1.5),
    SURGE_MAX_RADIUS_METERS: z.coerce.number().int().min(100).max(50000).default(7500),
    SURGE_BUSY_RETRY_CAP_MS: z.coerce.number().int().min(500).max(60000).default(10000),
    SURGE_HIGH_RETRY_CAP_MS: z.coerce.number().int().min(500).max(60000).default(5000),
    SURGE_CRITICAL_RETRY_CAP_MS: z.coerce.number().int().min(500).max(60000).default(3000),

    GROQ_API_KEY: z.string().trim().min(1).optional(),
    GROQ_MODEL: z.string().trim().min(1).default('openai/gpt-oss-20b'),
    AI_SUPPORT_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    AI_SUPPORT_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(5000),

    RATE_LIMIT_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    RATE_LIMIT_SUPPORT_MAX: z.coerce.number().int().min(1).max(10000).default(10),
    RATE_LIMIT_SUPPORT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86400).default(60),
    RATE_LIMIT_PROFILE_MAX: z.coerce.number().int().min(1).max(10000).default(10),
    RATE_LIMIT_PROFILE_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86400).default(60),
    RATE_LIMIT_ORDER_CREATE_MAX: z.coerce.number().int().min(1).max(100000).default(600),
    RATE_LIMIT_ORDER_CREATE_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86400).default(60),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (!data.DATABASE_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL is required in production',
        });
      }
      if (!data.JWT_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message: 'JWT_SECRET is required in production',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}

export const env: Env = parseEnv(process.env);
