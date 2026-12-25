import { handleSchedule } from '@vercel/schedules';
import { env } from '../src/config/env.js';
import { getPool } from '../src/db/pool.js';
import { createDefaultQueuePublisher } from '../src/modules/dispatch/dispatch.queue.js';
import { recoverOverdueDispatchJobs } from '../src/modules/dispatch/dispatch.service.js';

export const POST = handleSchedule(async (_metadata) => {
  const pool = getPool(env);
  const publisher = createDefaultQueuePublisher();
  await recoverOverdueDispatchJobs(pool, publisher, 20);
});
