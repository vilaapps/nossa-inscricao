import { ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RateLimitGuard, RateLimit, RATE_LIMIT_KEY } from './rate-limit.guard';

describe('RateLimitGuard', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, NODE_ENV: 'production' };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  function createContext(
    reqOverrides: Record<string, unknown> = {},
    setHeader = jest.fn(),
  ): ExecutionContext {
    const req = {
      method: 'POST',
      url: '/api/coupons/validate',
      route: { path: '/coupons/validate' },
      headers: { 'x-forwarded-for': '203.0.113.42, 10.0.0.1' },
      ip: '127.0.0.1',
      ...reqOverrides,
    };
    const res = { setHeader };

    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as unknown as ExecutionContext;
  }

  it('should define RateLimit metadata decorator accurately', () => {
    class TestCtrl {
      @RateLimit(10, 30_000)
      handle() {}
    }
    const meta = Reflect.getMetadata(RATE_LIMIT_KEY, TestCtrl.prototype.handle);
    expect(meta).toEqual({ limit: 10, windowMs: 30_000 });

    class DefaultWinCtrl {
      @RateLimit(5)
      handle() {}
    }
    const metaDefault = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      DefaultWinCtrl.prototype.handle,
    );
    expect(metaDefault).toEqual({ limit: 5, windowMs: 60_000 });
  });

  it('should bypass in test mode unless ENABLE_RATE_LIMIT_IN_TEST is true', () => {
    process.env.NODE_ENV = 'test';
    const reflector = { getAllAndOverride: jest.fn() } as unknown as Reflector;
    const guard = new RateLimitGuard(reflector);

    expect(guard.canActivate(createContext())).toBe(true);
    expect(reflector.getAllAndOverride).not.toHaveBeenCalled();
  });

  it('should enforce configured limits, set headers, and throw 429 when exceeded', () => {
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValue({ limit: 2, windowMs: 60_000 }),
    } as unknown as Reflector;
    const guard = new RateLimitGuard(reflector);
    const setHeader = jest.fn();
    const ctx = createContext({}, setHeader);

    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(true);

    expect(() => guard.canActivate(ctx)).toThrow(
      new HttpException(
        'Muitas requisições em sequência. Aguarde antes de tentar novamente.',
        HttpStatus.TOO_MANY_REQUESTS,
      ),
    );
    expect(setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
  });

  // Permite desligar o limite em ambiente de teste de carga (DEV) via flag explícita
  it('should bypass rate limiting when RATE_LIMIT_ENABLED is "false"', () => {
    // Arrange
    process.env.RATE_LIMIT_ENABLED = 'false';
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValue({ limit: 1, windowMs: 60_000 }),
    } as unknown as Reflector;
    const guard = new RateLimitGuard(reflector);
    const ctx = createContext();

    // Act
    const results = [
      guard.canActivate(ctx),
      guard.canActivate(ctx),
      guard.canActivate(ctx),
    ];

    // Assert
    expect(results).toEqual([true, true, true]);
    expect(reflector.getAllAndOverride).not.toHaveBeenCalled();
  });

  // Qualquer valor diferente de "false" mantém o limite ativo (padrão seguro)
  it('should keep rate limiting active when RATE_LIMIT_ENABLED is not "false"', () => {
    // Arrange
    process.env.RATE_LIMIT_ENABLED = 'true';
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValue({ limit: 1, windowMs: 60_000 }),
    } as unknown as Reflector;
    const guard = new RateLimitGuard(reflector);
    const ctx = createContext();
    guard.canActivate(ctx);

    // Act & Assert
    expect(() => guard.canActivate(ctx)).toThrow(HttpException);
  });

  it('should use default options, fallback IP/route keys, and purge expired buckets when > 5000', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as Reflector;
    const guard = new RateLimitGuard(reflector);

    const internalBuckets = (guard as any).buckets as Map<string, any>;
    for (let i = 0; i < 5001; i++) {
      internalBuckets.set(`old-${i}`, { count: 1, resetAt: 0 });
    }
    internalBuckets.set('active-entry', {
      count: 1,
      resetAt: Date.now() + 60_000,
    });

    const ctx = createContext({
      method: undefined,
      route: undefined,
      url: undefined,
      headers: {},
      ip: undefined,
    });

    expect(guard.canActivate(ctx)).toBe(true);
    expect(internalBuckets.size).toBe(2);
  });
});
