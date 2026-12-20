import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const RATE_LIMIT_KEY = 'syncflow:rate_limit';

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

export const RateLimit = (limit: number, windowMs: number = 60_000) =>
  SetMetadata(RATE_LIMIT_KEY, { limit, windowMs });

interface BucketEntry {
  count: number;
  resetAt: number;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly defaultOptions: RateLimitOptions = {
    limit: 60,
    windowMs: 60_000,
  };

  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (
      process.env.NODE_ENV === 'test' &&
      process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true'
    ) {
      return true;
    }

    // Flag explícita para testes de carga em DEV; qualquer outro valor mantém o limite ativo
    if (process.env.RATE_LIMIT_ENABLED === 'false') {
      return true;
    }

    const options =
      this.reflector.getAllAndOverride<RateLimitOptions>(RATE_LIMIT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) || this.defaultOptions;

    const req = context.switchToHttp().getRequest();
    const res = context.switchToHttp().getResponse();

    const forwarded = req.headers?.['x-forwarded-for'];
    const clientIp =
      (typeof forwarded === 'string'
        ? forwarded.split(',')[0].trim()
        : undefined) ||
      req.ip ||
      'unknown';

    const routeKey = `${req.method || 'GET'}:${req.route?.path || req.url || '/'}`;
    const bucketKey = `${clientIp}:${routeKey}`;
    const now = Date.now();

    if (this.buckets.size > 5000) {
      for (const [k, v] of this.buckets.entries()) {
        if (now >= v.resetAt) {
          this.buckets.delete(k);
        }
      }
    }

    const current = this.buckets.get(bucketKey);
    if (!current || now >= current.resetAt) {
      this.buckets.set(bucketKey, {
        count: 1,
        resetAt: now + options.windowMs,
      });
      res.setHeader?.('X-RateLimit-Limit', String(options.limit));
      res.setHeader?.('X-RateLimit-Remaining', String(options.limit - 1));
      return true;
    }

    current.count += 1;
    const remaining = Math.max(0, options.limit - current.count);
    res.setHeader?.('X-RateLimit-Limit', String(options.limit));
    res.setHeader?.('X-RateLimit-Remaining', String(remaining));

    if (current.count > options.limit) {
      const retryAfterSec = Math.ceil((current.resetAt - now) / 1000);
      res.setHeader?.('Retry-After', String(retryAfterSec));
      throw new HttpException(
        'Muitas requisições em sequência. Aguarde antes de tentar novamente.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
