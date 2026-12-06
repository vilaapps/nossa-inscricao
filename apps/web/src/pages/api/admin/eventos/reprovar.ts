import type { APIRoute } from 'astro';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  jsonResponse,
} from '../../../../lib/server/auth-guard';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ADMIN') {
    return jsonResponse(
      { message: 'Acesso negado. Apenas administradores podem reprovar eventos.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const { eventId, reason } = body || {};

    if (!eventId || !reason) {
      return jsonResponse(
        { message: 'eventId e reason (motivo) são obrigatórios.' },
        400,
      );
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
    });

    if (!event || event.deletedAt) {
      return jsonResponse({ message: 'Evento não encontrado.' }, 404);
    }

    if (event.status !== 'DRAFT') {
      return jsonResponse(
        { message: 'Apenas eventos em rascunho (DRAFT) podem ser reprovados.' },
        400,
      );
    }

    const updatedEvent = await prisma.event.update({
      where: { id: eventId },
      data: {
        status: 'REJECTED',
        rejectionReason: String(reason).trim().slice(0, 500),
        rejectedAt: new Date(),
      },
    });

    return jsonResponse({
      success: true,
      eventId: updatedEvent.id,
      status: updatedEvent.status,
    });
  } catch (err) {
    console.error('Erro na rota reprovar:', err);
    return jsonResponse(
      { message: 'Ocorreu um erro interno ao reprovar o evento.' },
      500,
    );
  }
};
