import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { verifyToken } from '@clerk/backend';

@Injectable()
export class ClerkAuthGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    // Bypass permitido estritamente em suíte automatizada de testes (NODE_ENV === 'test')
    const userIdHeader = request.headers['x-user-id'];
    if (
      process.env.NODE_ENV === 'test' &&
      typeof userIdHeader === 'string' &&
      userIdHeader.trim().length > 0
    ) {
      request.user = { id: userIdHeader.trim() };
      return true;
    }

    const secretKey = process.env.CLERK_SECRET_KEY?.trim();
    if (!secretKey) {
      throw new UnauthorizedException(
        'Authentication service is not configured',
      );
    }

    const authHeader = request.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      throw new UnauthorizedException('Missing authorization token');
    }

    const [type, token] = authHeader.split(' ');
    if (type !== 'Bearer' || !token) {
      throw new UnauthorizedException('Invalid authorization token format');
    }

    try {
      const verified = await verifyToken(token, { secretKey });
      if (!verified?.sub) {
        throw new UnauthorizedException('Invalid token subject');
      }
      request.user = { id: verified.sub };
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException(
        `Unauthorized: ${(error as Error).message}`,
      );
    }
  }
}
