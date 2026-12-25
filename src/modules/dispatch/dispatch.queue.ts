import { QueueClient } from '@vercel/queue';
import { z } from 'zod';
import { logger } from '../../lib/logger.js';

export const DISPATCH_QUEUE_TOPIC = 'tomato-dispatch';

export const dispatchMessageSchema = z.object({
  job_id: z.string().uuid(),
  generation: z.number().int().min(1),
});

export type DispatchMessage = z.infer<typeof dispatchMessageSchema>;

export interface PublishOptions {
  delaySeconds?: number;
  idempotencyKey?: string;
}

export interface DispatchQueuePublisher {
  publish(message: DispatchMessage, options?: PublishOptions): Promise<void>;
}

let vercelQueueClient: QueueClient | null = null;

export function getVercelQueueClient(): QueueClient {
  if (!vercelQueueClient) {
    vercelQueueClient = new QueueClient();
  }
  return vercelQueueClient;
}

export class VercelQueuePublisher implements DispatchQueuePublisher {
  async publish(message: DispatchMessage, options?: PublishOptions): Promise<void> {
    const client = getVercelQueueClient();
    await client.send(DISPATCH_QUEUE_TOPIC, message, {
      delaySeconds: options?.delaySeconds,
      idempotencyKey: options?.idempotencyKey ?? `${message.job_id}:g${message.generation}`,
    });
  }
}

export class NoopQueuePublisher implements DispatchQueuePublisher {
  async publish(_message: DispatchMessage, _options?: PublishOptions): Promise<void> {
    // Local development uses the PostgreSQL polling worker.
  }
}

export function createDefaultQueuePublisher(): DispatchQueuePublisher {
  if (process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV)) {
    return new VercelQueuePublisher();
  }
  return new NoopQueuePublisher();
}

export async function publishDispatchMessageSafely(
  publisher: DispatchQueuePublisher,
  message: DispatchMessage,
  options?: PublishOptions,
): Promise<boolean> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await publisher.publish(message, options);
      return true;
    } catch (err) {
      logger.warn(
        {
          jobId: message.job_id,
          generation: message.generation,
          attempt,
          err: err instanceof Error ? err.message : 'Unknown queue publish error',
        },
        'Failed to publish dispatch queue message',
      );
    }
  }
  return false;
}
