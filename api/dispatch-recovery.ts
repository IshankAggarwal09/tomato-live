import { handleSchedule } from '@vercel/schedules';
import { env } from '../src/config/env.js';
import { getPool } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';
import { createDefaultQueuePublisher } from '../src/modules/dispatch/dispatch.queue.js';
import { recoverOverdueDispatchJobs } from '../src/modules/dispatch/dispatch.service.js';

export const POST = handleSchedule(async (_metadata) => {
  const start = performance.now();
  logger.info({ event: 'dispatch_recovery_start' }, 'Starting scheduled dispatch recovery');
  const pool = getPool(env);
  const publisher = createDefaultQueuePublisher();
  const recovered = await recoverOverdueDispatchJobs(pool, publisher, 20);
  const durationMs = Math.round(performance.now() - start);
  logger.info(
    { event: 'dispatch_recovery_complete', recovered, durationMs },
    'Completed scheduled dispatch recovery',
  );
});
