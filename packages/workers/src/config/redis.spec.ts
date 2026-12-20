import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('redisConnection Config', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  // deve retornar as opções de conexão corretas quando UPSTASH_REDIS_URL estiver configurada
  it('should return connection options when UPSTASH_REDIS_URL is defined', async () => {
    // Arrange
    delete process.env.REDIS_URL;
    process.env.UPSTASH_REDIS_URL = 'redis://localhost:6379';

    // Act
    const { redisConnection } = await import('./redis');

    // Assert
    expect(redisConnection).toBeDefined();
    expect((redisConnection as any).url).toBe('redis://localhost:6379');
    expect((redisConnection as any).family).toBe(0);
    expect((redisConnection as any).maxRetriesPerRequest).toBeNull();
    expect((redisConnection as any).enableReadyCheck).toBe(false);
  });

  // deve priorizar REDIS_URL (ex.: Railway Private Networking) quando configurada
  it('should prefer REDIS_URL over UPSTASH_REDIS_URL with dual-stack family: 0', async () => {
    // Arrange
    process.env.REDIS_URL = 'redis://default:secret@redis.railway.internal:6379';
    process.env.UPSTASH_REDIS_URL = 'rediss://legacy.upstash.io:6379';

    // Act
    const { redisConnection } = await import('./redis');

    // Assert
    expect((redisConnection as any).url).toBe(
      'redis://default:secret@redis.railway.internal:6379',
    );
    expect((redisConnection as any).family).toBe(0);
  });

  // deve lançar um erro quando nenhuma URL do Redis estiver configurada
  it('should throw an error when both REDIS_URL and UPSTASH_REDIS_URL are undefined', async () => {
    // Arrange
    delete process.env.REDIS_URL;
    delete process.env.UPSTASH_REDIS_URL;

    // Act & Assert
    await expect(import('./redis')).rejects.toThrow(
      'REDIS_URL or UPSTASH_REDIS_URL environment variable is required',
    );
  });
});
