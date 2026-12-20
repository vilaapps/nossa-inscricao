import { isOriginAllowed, getCorsOptions } from './cors.config';
import { Logger } from '@nestjs/common';

describe('CORS Configuration (cors.config)', () => {
  describe('isOriginAllowed', () => {
    it('should allow requests with undefined or empty origin (mobile, curl, server-to-server)', () => {
      expect(isOriginAllowed(undefined, [], 'production')).toBe(true);
      expect(isOriginAllowed('', [], 'production')).toBe(true);
      expect(isOriginAllowed(undefined)).toBe(true);
    });

    it('should allow any origin in development or test mode', () => {
      expect(isOriginAllowed('https://any-domain.xyz', [], 'development')).toBe(
        true,
      );
      expect(isOriginAllowed('http://localhost:4321', [], 'test')).toBe(true);
    });

    it('should allow origins explicitly configured in allowedOrigins list', () => {
      expect(
        isOriginAllowed(
          'https://nossa-inscricao-staging.vercel.app',
          ['https://nossa-inscricao-staging.vercel.app'],
          'production',
        ),
      ).toBe(true);
    });

    it('should allow only HTTPS production domain nossainscricao.com.br and its HTTPS subdomains', () => {
      expect(
        isOriginAllowed('https://nossainscricao.com.br', [], 'production'),
      ).toBe(true);
      expect(
        isOriginAllowed('https://www.nossainscricao.com.br', [], 'production'),
      ).toBe(true);
      expect(
        isOriginAllowed('https://app.nossainscricao.com.br', [], 'production'),
      ).toBe(true);
    });

    it('should reject arbitrary *.vercel.app, localhost, plain HTTP, and external domains in production', () => {
      expect(
        isOriginAllowed('https://attacker-app.vercel.app', [], 'production'),
      ).toBe(false);
      expect(isOriginAllowed('http://localhost:4321', [], 'production')).toBe(
        false,
      );
      expect(isOriginAllowed('http://127.0.0.1:8080', [], 'production')).toBe(
        false,
      );
      expect(
        isOriginAllowed('http://nossainscricao.com.br', [], 'production'),
      ).toBe(false);
      expect(
        isOriginAllowed('https://malicious-site.com', [], 'production'),
      ).toBe(false);
      expect(
        isOriginAllowed('https://fake-nossainscricao.com.br', [], 'production'),
      ).toBe(false);
    });
  });

  describe('getCorsOptions', () => {
    it('should configure CORS options excluding x-user-id in production and including it in test', () => {
      const prodOptions = getCorsOptions(
        'https://nossainscricao.com.br',
        'production',
      );
      expect(prodOptions.credentials).toBe(true);
      expect(prodOptions.methods).toBe(
        'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
      );
      expect(prodOptions.optionsSuccessStatus).toBe(204);
      expect(prodOptions.allowedHeaders).toContain('Authorization');
      expect(prodOptions.allowedHeaders).toContain('Idempotency-Key');
      expect(prodOptions.allowedHeaders).not.toContain('x-user-id');

      const testOptions = getCorsOptions(undefined, 'test');
      expect(testOptions.allowedHeaders).toContain('x-user-id');
    });

    it('should execute origin callback returning true for allowed origin', (done) => {
      const options = getCorsOptions('https://custom.com', 'production');
      const originCallback = options.origin as (
        origin: string | undefined,
        cb: (err: Error | null, allow?: boolean) => void,
      ) => void;

      originCallback('https://nossainscricao.com.br', (err, allow) => {
        expect(err).toBeNull();
        expect(allow).toBe(true);
        done();
      });
    });

    it('should execute origin callback returning false and log warning for disallowed origin', (done) => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const options = getCorsOptions(undefined, 'production');
      const originCallback = options.origin as (
        origin: string | undefined,
        cb: (err: Error | null, allow?: boolean) => void,
      ) => void;

      originCallback('https://unauthorized-domain.com', (err, allow) => {
        expect(err).toBeNull();
        expect(allow).toBe(false);
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('https://unauthorized-domain.com'),
        );
        warnSpy.mockRestore();
        done();
      });
    });
  });
});
