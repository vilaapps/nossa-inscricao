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
          'Acesso negado. Apenas organizadores ou administradores podem excluir eventos.',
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
      include: {
        registrations: {
          where: {
            deletedAt: null,
            OR: [{ status: 'CONFIRMED' }, { paymentStatus: 'PAID' }],
          },
        },
      },
    });

    if (!event || event.deletedAt) {
      return jsonResponse({ message: 'Evento não encontrado.' }, 404);
    }

    if (!hasTenantAccess(user, event.tenantId)) {
      return jsonResponse(
        { message: 'Acesso negado. Você só pode excluir eventos da sua organização.' },
        403,
      );
    }

    const isDraft = event.status === 'DRAFT';
    const isRejected = event.status === 'REJECTED';
    const isPublishedWithoutRegistrations =
      event.status === 'PUBLISHED' && event.registrations.length === 0;

    if (!isDraft && !isRejected && !isPublishedWithoutRegistrations) {
      return jsonResponse(
        {
          message:
            'Acesso negado. Apenas rascunhos, eventos rejeitados ou eventos publicados sem inscrições pagas podem ser excluídos.',
        },
        400,
      );
    }

    // Soft Delete obrigatório conforme arquitetura Zero-Trust
    await prisma.event.update({
      where: { id: eventId },
      data: {
        status: 'ARCHIVED',
        deletedAt: new Date(),
      },
    });

    return jsonResponse({
      success: true,
      message: 'Evento excluído com sucesso.',
    });
  } catch (err) {
    console.error('Erro na rota excluir:', err);
    return jsonResponse(
      { message: 'Ocorreu um erro interno ao excluir o evento.' },
      500,
    );
  }
};
