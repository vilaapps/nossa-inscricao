import { ConnectionOptions } from 'bullmq';

function getRedisConnection(): ConnectionOptions {
  const redisUrl = process.env.REDIS_URL || process.env.UPSTASH_REDIS_URL;

  if (!redisUrl) {
    throw new Error(
      'REDIS_URL or UPSTASH_REDIS_URL environment variable is required',
    );
  }

  return {
    url: redisUrl,
    family: 0,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

export const redisConnection = getRedisConnection();
