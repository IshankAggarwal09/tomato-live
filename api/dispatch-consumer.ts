import { getVercelQueueClient } from '../src/modules/dispatch/dispatch.queue.js';
import { handleDispatchQueueMessage } from '../src/modules/dispatch/dispatch.consumer.js';

const queueClient = getVercelQueueClient();

export const POST = queueClient.handleNodeCallback(async (message) => {
  await handleDispatchQueueMessage(message);
});
