import { SecurityHeadersMiddleware } from './security-headers.middleware';
import { Request, Response } from 'express';

describe('SecurityHeadersMiddleware', () => {
  it('should attach strict HTTP security headers and strip X-Powered-By', () => {
    const middleware = new SecurityHeadersMiddleware();
    const headers: Record<string, string> = {};
    const removeHeader = jest.fn();
    const setHeader = jest.fn((key: string, val: string) => {
      headers[key] = val;
    });
    const next = jest.fn();

    middleware.use(
      {} as Request,
      { removeHeader, setHeader } as unknown as Response,
      next,
    );

    expect(removeHeader).toHaveBeenCalledWith('X-Powered-By');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Strict-Transport-Security']).toContain('max-age=63072000');
    expect(headers['Content-Security-Policy']).toContain(
      "frame-ancestors 'none'",
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
