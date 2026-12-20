import { Queue } from 'bullmq';
import { QueueName } from '@syncflow/shared';
import { redisConnection } from './redis';

const queues: Partial<Record<QueueName, Queue>> = {};

export function getQueue(name: QueueName): Queue {
  if (!queues[name]) {
    queues[name] = new Queue(name, {
      connection: redisConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
        removeOnComplete: true,
        removeOnFail: {
          count: 50,
          age: 86400,
        },
      },
    });
  }
  return queues[name]!;
}

export async function closeAllQueues(): Promise<void> {
  const activeQueues = Object.values(queues);
  await Promise.all(activeQueues.map((queue) => queue.close()));

  for (const key of Object.keys(queues)) {
    delete queues[key as QueueName];
  }
}
