import type { APIRoute } from 'astro';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  hasTenantAccess,
  jsonResponse,
} from '../../../../lib/server/auth-guard';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' && user.role !== 'ADMIN') {
    return jsonResponse(
      {
        message:
          'Acesso negado. Apenas organizadores ou administradores podem arquivar eventos.',
      },
      403,
    );
  }

  try {
    const body = await request.json();
    const { eventId } = body || {};

    if (!eventId) {
      return jsonResponse({ message: 'eventId é obrigatório.' }, 400);
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
    });

    if (!event || event.deletedAt) {
      return jsonResponse({ message: 'Evento não encontrado.' }, 404);
    }

    if (!hasTenantAccess(user, event.tenantId)) {
      return jsonResponse(
        { message: 'Acesso negado. Você só pode arquivar eventos da sua organização.' },
        403,
      );
    }

    await prisma.event.update({
      where: { id: eventId },
      data: {
        status: 'ARCHIVED',
        archivedAt: new Date(),
      },
    });

    return jsonResponse({
      success: true,
      message: 'Evento arquivado com sucesso.',
    });
  } catch (err) {
    console.error('Erro na rota arquivar:', err);
    return jsonResponse(
      { message: 'Ocorreu um erro interno ao arquivar o evento.' },
      500,
    );
  }
};
