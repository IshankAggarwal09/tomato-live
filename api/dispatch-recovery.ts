import type { IncomingMessage, ServerResponse } from 'node:http';
import { env } from '../src/config/env.js';
import { getPool } from '../src/db/pool.js';
import { createDefaultQueuePublisher } from '../src/modules/dispatch/dispatch.queue.js';
import { recoverOverdueDispatchJobs } from '../src/modules/dispatch/dispatch.service.js';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && req.headers.authorization !== `Bearer ${cronSecret}`) {
    res.statusCode = 401;
    res.end('Unauthorized');
    return;
  }

  const pool = getPool(env);
  const publisher = createDefaultQueuePublisher();
  const recovered = await recoverOverdueDispatchJobs(pool, publisher, 20);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ recovered }));
}
