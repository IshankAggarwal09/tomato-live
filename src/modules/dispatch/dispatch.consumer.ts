import { env } from '../../config/env.js';
import { getPool } from '../../db/pool.js';
import {
  createDefaultQueuePublisher,
  type DispatchQueuePublisher,
  dispatchMessageSchema,
  publishDispatchMessageSafely,
} from './dispatch.queue.js';
import { buildSurgeConfig } from '../surge/surge.service.js';
import { processSingleDispatchJob } from './dispatch.service.js';

export async function handleDispatchQueueMessage(
  rawMessage: unknown,
  publisher: DispatchQueuePublisher = createDefaultQueuePublisher(),
): Promise<void> {
  const msg = dispatchMessageSchema.parse(rawMessage);
  const pool = getPool(env);

  const outcome = await processSingleDispatchJob(
    pool,
    msg.job_id,
    {
      radiusMeters: env.DISPATCH_RADIUS_METERS,
      retryBackoffMs: env.DISPATCH_RETRY_BACKOFF_MS,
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
    },
    msg.generation,
  );

  if (outcome.outcome === 'LOCK_CONTENTION') {
    throw new Error(`Dispatch job ${msg.job_id} experienced lock contention; retrying`);
  }

  if (outcome.outcome === 'OFFER_CREATED' || outcome.outcome === 'NO_RIDERS_AVAILABLE') {
    const published = await publishDispatchMessageSafely(
      publisher,
      { job_id: msg.job_id, generation: outcome.nextGeneration },
      { delaySeconds: outcome.delaySeconds },
    );
    if (!published) {
      throw new Error(`Failed to publish next dispatch generation for job ${msg.job_id}`);
    }
  } else if (outcome.outcome === 'OBSOLETE_GENERATION') {
    // Republish the current valid generation using its deterministic idempotency key
    // so lost next-gen notifications recover without duplicating already-published ones.
    await publishDispatchMessageSafely(
      publisher,
      { job_id: msg.job_id, generation: outcome.currentGeneration },
      {
        delaySeconds: outcome.isDue ? undefined : outcome.delaySeconds,
        idempotencyKey: `${msg.job_id}:g${outcome.currentGeneration}`,
      },
    );
  } else if (outcome.outcome === 'FUTURE_JOB') {
    const published = await publishDispatchMessageSafely(
      publisher,
      { job_id: msg.job_id, generation: outcome.generation },
      {
        delaySeconds: outcome.delaySeconds,
        idempotencyKey: `${msg.job_id}:g${outcome.generation}:r${Date.now()}`,
      },
    );
    if (!published) {
      throw new Error(`Failed to republish future dispatch job ${msg.job_id}`);
    }
  }
}
