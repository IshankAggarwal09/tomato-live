import 'dotenv/config';
import { env } from '../config/env.js';
import { closePool, getPool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { processDueDispatchJobs } from '../modules/dispatch/dispatch.service.js';

if (env.NODE_ENV === 'production') {
  throw new Error('Local polling worker must not run in production');
}

const pool = getPool(env);
let running = true;

async function tick(): Promise<void> {
  if (!running) return;
  try {
    await processDueDispatchJobs(pool, {
      radiusMeters: env.DISPATCH_RADIUS_METERS,
      retryBackoffMs: env.DISPATCH_RETRY_BACKOFF_MS,
      batchSize: env.DISPATCH_BATCH_SIZE,
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : err }, 'Dispatch worker tick failed');
  }
  if (running) {
    setTimeout(tick, env.DISPATCH_POLL_INTERVAL_MS).unref();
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
void tick();

async function shutdown(signal: string): Promise<void> {
  running = false;
  logger.info({ signal }, 'Dispatch worker shutting down');
  await closePool();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
