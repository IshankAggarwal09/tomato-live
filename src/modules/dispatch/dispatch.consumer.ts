import { env } from '../../config/env.js';
import { getPool } from '../../db/pool.js';
import {
  createDefaultQueuePublisher,
  dispatchMessageSchema,
  publishDispatchMessageSafely,
} from './dispatch.queue.js';
import { processSingleDispatchJob } from './dispatch.service.js';

export async function handleDispatchQueueMessage(rawMessage: unknown): Promise<void> {
  const msg = dispatchMessageSchema.parse(rawMessage);
  const pool = getPool(env);
  const publisher = createDefaultQueuePublisher();

  const outcome = await processSingleDispatchJob(
    pool,
    msg.job_id,
    {
      radiusMeters: env.DISPATCH_RADIUS_METERS,
      retryBackoffMs: env.DISPATCH_RETRY_BACKOFF_MS,
    },
    msg.generation,
  );

  if (outcome.outcome === 'OFFER_CREATED' || outcome.outcome === 'NO_RIDERS_AVAILABLE') {
    await publishDispatchMessageSafely(
      publisher,
      { job_id: msg.job_id, generation: outcome.nextGeneration },
      { delaySeconds: outcome.delaySeconds },
    );
  } else if (outcome.outcome === 'FUTURE_JOB') {
    await publishDispatchMessageSafely(
      publisher,
      { job_id: msg.job_id, generation: outcome.generation },
      { delaySeconds: outcome.delaySeconds },
    );
  }
}
