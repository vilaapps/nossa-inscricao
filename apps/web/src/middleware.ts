import { clerkMiddleware, createRouteMatcher } from '@clerk/astro/server';
import {
  getOrSyncAuthenticatedUser,
  applyWebSecurityHeaders,
  jsonResponse,
} from './lib/server/auth-guard';

const isPublicRoute = createRouteMatcher([
  '/',
  '/eventos/(.*)',
  '/embed/(.*)',
  '/verificar/(.*)',
  '/termos',
  '/privacidade',
  '/suporte',
  '/sign-in(.*)',
  '/sign-up(.*)',
  '/api/logs',
]);

const isStrictAdminApiRoute = (pathname: string): boolean =>
  pathname === '/api/admin/eventos/aprovar' ||
  pathname === '/api/admin/eventos/reprovar' ||
  pathname.startsWith('/api/admin/tenants/') ||
  pathname.startsWith('/api/admin/organizadores/');

export const onRequest = clerkMiddleware(async (auth, context, next) => {
  const { userId, redirectToSignIn } = auth();
  const url = new URL(context.request.url);

  if (!userId && !isPublicRoute(context.request)) {
    if (url.pathname.startsWith('/api/')) {
      return applyWebSecurityHeaders(
        jsonResponse({ message: 'Usuário não autenticado.' }, 401),
      );
    }
    return redirectToSignIn();
  }

  if (userId) {
    const dbUser = await getOrSyncAuthenticatedUser(context.locals);

    if (url.pathname.startsWith('/admin')) {
      if (!dbUser || dbUser.role !== 'ADMIN') {
        return applyWebSecurityHeaders(context.redirect('/painel-organizador'));
      }
    }

    if (isStrictAdminApiRoute(url.pathname)) {
      if (!dbUser || dbUser.role !== 'ADMIN') {
        return applyWebSecurityHeaders(
          jsonResponse(
            { message: 'Acesso negado. Permissão exclusiva de administrador.' },
            403,
          ),
        );
      }
    }
  }

  const response = await next();
  return applyWebSecurityHeaders(response, {
    allowFrameEmbed: url.pathname.startsWith('/embed/'),
  });
});
