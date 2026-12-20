import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import { Logger } from '@nestjs/common';

const corsLogger = new Logger('CORS');

/**
 * Avalia se a origem recebida na requisição HTTP é permitida pela política estrita de CORS.
 * Em produção, bloqueia *.vercel.app genéricos de terceiros, localhost e conexões HTTP sem TLS.
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[] = [],
  nodeEnv: string = process.env.NODE_ENV || 'development',
): boolean {
  if (!origin) {
    return true;
  }

  if (nodeEnv === 'development' || nodeEnv === 'test') {
    return true;
  }

  if (allowedOrigins.includes(origin)) {
    return true;
  }

  const isOfficialHttpsDomain =
    origin === 'https://nossainscricao.com.br' ||
    origin === 'https://www.nossainscricao.com.br' ||
    /^https:\/\/[a-z0-9-]+\.nossainscricao\.com\.br$/i.test(origin);

  return isOfficialHttpsDomain;
}

/**
 * Cria a configuração de CORS do NestJS com logging preventivo de origens bloqueadas.
 */
export function getCorsOptions(
  webUrlEnv: string | undefined = process.env.WEB_URL,
  nodeEnv: string = process.env.NODE_ENV || 'development',
): CorsOptions {
  const allowedOrigins = webUrlEnv
    ? webUrlEnv.split(',').map((origin) => origin.trim())
    : ['http://localhost:4321'];

  const allowedHeaders = [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'Origin',
    'Idempotency-Key',
  ];

  if (nodeEnv === 'test') {
    allowedHeaders.push('x-user-id');
  }

  return {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      const allowed = isOriginAllowed(origin, allowedOrigins, nodeEnv);

      if (allowed) {
        callback(null, true);
      } else {
        corsLogger.warn(
          `[CORS] Bloqueada requisição da origem não permitida: "${origin}"`,
        );
        callback(null, false);
      }
    },
    credentials: true,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders,
    optionsSuccessStatus: 204,
  };
}
