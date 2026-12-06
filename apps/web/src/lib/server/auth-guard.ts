import { prisma } from './prisma';

export interface AuthenticatedDbUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
  tenantId: string | null;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

export function jsonResponse(
  payload: Record<string, unknown>,
  status: number = 200,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function checkWebRateLimit(
  key: string,
  limit: number,
  windowMs: number = 60_000,
): { allowed: boolean; retryAfterSec: number } {
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true') {
    return { allowed: true, retryAfterSec: 0 };
  }

  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, b] of rateBuckets.entries()) {
      if (now >= b.resetAt) {
        rateBuckets.delete(k);
      }
    }
  }

  const existing = rateBuckets.get(key);
  if (!existing || now >= existing.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  existing.count += 1;
  if (existing.count > limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function resetWebRateLimiterForTests(): void {
  rateBuckets.clear();
}

export function hasTenantAccess(
  user: Pick<AuthenticatedDbUser, 'role' | 'tenantId'> | null | undefined,
  resourceTenantId: string | null | undefined,
): boolean {
  if (!user || !resourceTenantId) {
    return false;
  }
  if (user.role === 'ADMIN') {
    return true;
  }
  return (
    user.role === 'ORGANIZER' &&
    Boolean(user.tenantId) &&
    user.tenantId === resourceTenantId
  );
}

/**
 * Obtém ou sincroniza o usuário autenticado exclusivamente a partir dos dados verificados do Clerk.
 * Jamais confia em e-mail ou role vindos do body da requisição.
 */
export async function getOrSyncAuthenticatedUser(
  locals: App.Locals,
): Promise<AuthenticatedDbUser | null> {
  const cached = (locals as any).dbUser as AuthenticatedDbUser | undefined;
  if (cached) {
    return cached;
  }

  const auth = locals.auth();
  const userId = auth?.userId;
  if (!userId) {
    return null;
  }

  let user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (user?.deletedAt) {
    return null;
  }

  const configuredSuperAdminEmail = (
    process.env.SUPER_ADMIN_EMAIL || ''
  )
    .trim()
    .toLowerCase();

  if (!user) {
    const clerkUser = await locals.currentUser();
    const verifiedEmail = clerkUser?.emailAddresses?.[0]?.emailAddress
      ?.trim()
      .toLowerCase();

    if (!clerkUser || !verifiedEmail) {
      return null;
    }

    const fullName =
      `${clerkUser.firstName || ''} ${clerkUser.lastName || ''}`.trim() || null;

    const shouldBootstrapAdmin =
      Boolean(configuredSuperAdminEmail) &&
      verifiedEmail === configuredSuperAdminEmail;

    if (shouldBootstrapAdmin) {
      await prisma.tenant.upsert({
        where: { id: 'tenant-platform' },
        update: {},
        create: {
          id: 'tenant-platform',
          name: 'Plataforma Nossa Inscrição',
          commissionRate: 10.0,
        },
      });

      user = await prisma.user.create({
        data: {
          id: userId,
          email: verifiedEmail,
          name: fullName,
          role: 'ADMIN',
          tenantId: 'tenant-platform',
        },
      });
    } else {
      user = await prisma.user.create({
        data: {
          id: userId,
          email: verifiedEmail,
          name: fullName,
          role: 'PARTICIPANT',
        },
      });
    }
  } else if (
    configuredSuperAdminEmail &&
    user.email.toLowerCase() === configuredSuperAdminEmail &&
    user.role !== 'ADMIN'
  ) {
    user = await prisma.user.update({
      where: { id: user.id },
      data: { role: 'ADMIN' },
    });
  }

  const resolved: AuthenticatedDbUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tenantId: user.tenantId,
  };

  (locals as any).dbUser = resolved;
  return resolved;
}

export function applyWebSecurityHeaders(
  response: Response,
  options?: { allowFrameEmbed?: boolean },
): Response {
  const headers = new Headers(response.headers);
  const allowEmbed = Boolean(options?.allowFrameEmbed);

  headers.set('X-Content-Type-Options', 'nosniff');
  if (allowEmbed) {
    headers.delete('X-Frame-Options');
  } else {
    headers.set('X-Frame-Options', 'DENY');
  }
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set(
    'Strict-Transport-Security',
    'max-age=63072000; includeSubDomains; preload',
  );
  headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=()',
  );

  if (!headers.has('Content-Security-Policy')) {
    headers.set(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://*.clerk.accounts.dev https://clerk.nossainscricao.com.br https://challenges.cloudflare.com",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https://*.supabase.co https://*.clerk.com https://img.clerk.com",
        "connect-src 'self' http://localhost:* https://*.nossainscricao.com.br https://*.onrender.com https://*.supabase.co https://*.clerk.accounts.dev https://clerk.nossainscricao.com.br",
        "frame-src 'self' https://www.google.com https://maps.google.com https://www.google.com.br https://maps.google.com.br https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://*.supabase.co https://challenges.cloudflare.com",
        allowEmbed ? 'frame-ancestors *' : "frame-ancestors 'none'",
        "base-uri 'self'",
        "object-src 'none'",
      ].join('; '),
    );
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
