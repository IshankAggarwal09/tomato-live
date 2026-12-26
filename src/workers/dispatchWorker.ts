import 'dotenv/config';
import { env } from '../config/env.js';
import { closePool, getPool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { processDueDispatchJobs } from '../modules/dispatch/dispatch.service.js';
import { buildSurgeConfig } from '../modules/surge/surge.service.js';

if (env.NODE_ENV === 'production') {
  throw new Error('Local polling worker must not run in production');
}

if (env.DATABASE_URL) {
  const host = new URL(env.DATABASE_URL).hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('Local polling worker may only connect to localhost/127.0.0.1');
  }
}

const pool = getPool(env);
let running = true;
let activeTick: Promise<void> | null = null;

async function tick(): Promise<void> {
  if (!running) return;
  try {
    await processDueDispatchJobs(pool, {
      radiusMeters: env.DISPATCH_RADIUS_METERS,
      retryBackoffMs: env.DISPATCH_RETRY_BACKOFF_MS,
      batchSize: env.DISPATCH_BATCH_SIZE,
      batching: {
        enabled: env.BATCHING_ENABLED,
        maxPickupDistanceMeters: env.BATCHING_MAX_PICKUP_DISTANCE_METERS,
        maxExtraDistanceMeters: env.BATCHING_MAX_EXTRA_DISTANCE_METERS,
        maxExtraEtaSeconds: env.BATCHING_MAX_EXTRA_ETA_SECONDS,
        maxBatchSize: 2,
        etaConfig: {
          avgSpeedKmh: env.ETA_AVG_SPEED_KMH,
          roadFactor: env.ETA_ROAD_FACTOR,
          pickupHandlingSeconds: env.ETA_PICKUP_HANDLING_SECONDS,
        },
      },
      surge: buildSurgeConfig(env),
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : err }, 'Dispatch worker tick failed');
  }
  if (running) {
    setTimeout(() => {
      activeTick = tick();
    }, env.DISPATCH_POLL_INTERVAL_MS);
  }
}

logger.info(
  {
    pollMs: env.DISPATCH_POLL_INTERVAL_MS,
    radiusMeters: env.DISPATCH_RADIUS_METERS,
    batchSize: env.DISPATCH_BATCH_SIZE,
  },
  'TOMATO LIVE dispatch worker started',
);
activeTick = tick();

async function shutdown(signal: string): Promise<void> {
  running = false;
  logger.info({ signal }, 'Dispatch worker shutting down');
  if (activeTick) {
    await activeTick;
  }
  await closePool();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
