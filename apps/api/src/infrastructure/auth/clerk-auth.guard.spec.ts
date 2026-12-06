import { ClerkAuthGuard } from './clerk-auth.guard';
import { UnauthorizedException, ExecutionContext } from '@nestjs/common';
import { verifyToken } from '@clerk/backend';

jest.mock('@clerk/backend', () => {
  return {
    verifyToken: jest.fn(),
  };
});

describe('ClerkAuthGuard', () => {
  let guard: ClerkAuthGuard;
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    guard = new ClerkAuthGuard();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  const createMockContext = (
    headers: Record<string, unknown>,
  ): ExecutionContext => {
    const request = {
      headers,
      user: undefined,
    };
    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;
  };

  it('should authorize only when NODE_ENV is strictly test and x-user-id header is provided', async () => {
    const context = createMockContext({ 'x-user-id': 'usr_test_123' });
    process.env.NODE_ENV = 'test';

    const result = await guard.canActivate(context);
    const request = context.switchToHttp().getRequest();

    expect(result).toBe(true);
    expect(request.user).toEqual({ id: 'usr_test_123' });
  });

  it('should reject x-user-id bypass in production even if CLERK_SECRET_KEY is missing (fail-closed)', async () => {
    const context = createMockContext({ 'x-user-id': 'usr_attacker' });
    delete process.env.CLERK_SECRET_KEY;
    process.env.NODE_ENV = 'production';

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Authentication service is not configured'),
    );
  });

  it('should throw UnauthorizedException if authorization header is missing', async () => {
    const context = createMockContext({});
    process.env.CLERK_SECRET_KEY = 'sk_live_valid_secret';
    process.env.NODE_ENV = 'production';

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Missing authorization token'),
    );
  });

  it('should throw UnauthorizedException if authorization format is invalid', async () => {
    const context = createMockContext({ authorization: 'Basic credentials' });
    process.env.CLERK_SECRET_KEY = 'sk_live_valid_secret';
    process.env.NODE_ENV = 'production';

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Invalid authorization token format'),
    );
  });

  it('should throw UnauthorizedException if verified token has no sub claim', async () => {
    const context = createMockContext({ authorization: 'Bearer token_no_sub' });
    process.env.CLERK_SECRET_KEY = 'sk_live_valid_secret';
    process.env.NODE_ENV = 'production';

    (verifyToken as jest.Mock).mockResolvedValueOnce({});

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Invalid token subject'),
    );
  });

  it('should authorize and inject user info if token is verified successfully', async () => {
    const context = createMockContext({ authorization: 'Bearer token_valido' });
    process.env.CLERK_SECRET_KEY = 'sk_live_valid_secret';
    process.env.NODE_ENV = 'production';

    (verifyToken as jest.Mock).mockResolvedValueOnce({ sub: 'usr_clerk_999' });

    const result = await guard.canActivate(context);
    const request = context.switchToHttp().getRequest();

    expect(result).toBe(true);
    expect(request.user).toEqual({ id: 'usr_clerk_999' });
    expect(verifyToken).toHaveBeenCalledWith('token_valido', {
      secretKey: 'sk_live_valid_secret',
    });
  });

  it('should throw UnauthorizedException if Clerk token verification fails', async () => {
    const context = createMockContext({
      authorization: 'Bearer token_expirado',
    });
    process.env.CLERK_SECRET_KEY = 'sk_live_valid_secret';
    process.env.NODE_ENV = 'production';

    (verifyToken as jest.Mock).mockRejectedValueOnce(
      new Error('Token expired'),
    );

    await expect(guard.canActivate(context)).rejects.toThrow(
      new UnauthorizedException('Unauthorized: Token expired'),
    );
  });
});
