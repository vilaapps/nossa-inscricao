import type { APIRoute } from 'astro';
import {
  canTenantPublishPaidEvent,
  isPaidEvent,
} from '@syncflow/shared';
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
      { message: 'Acesso negado. Apenas administradores podem aprovar eventos.' },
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
        tenant: true,
        batches: true,
      },
    });

    if (!event || event.deletedAt) {
      return jsonResponse({ message: 'Evento não encontrado.' }, 404);
    }

    if (event.status !== 'DRAFT') {
      return jsonResponse(
        { message: 'Apenas eventos em rascunho (DRAFT) podem ser aprovados.' },
        400,
      );
    }

    // Guarda Fail-Closed: eventos pagos de parceiros exigem Conta de Recebimento Asaas APPROVED
    if (
      isPaidEvent(event.batches) &&
      !canTenantPublishPaidEvent(event.tenant)
    ) {
      const statusLabel = event.tenant?.asaasAccountStatus || 'NOT_CONFIGURED';
      return jsonResponse(
        {
          message: `Não é possível publicar este evento pago: a Conta de Recebimento Asaas da organização está com status "${statusLabel}". É necessário que a subconta ou Wallet ID esteja APPROVED.`,
          code: 'TENANT_RECEIVING_ACCOUNT_NOT_APPROVED',
        },
        422,
      );
    }

    const updatedEvent = await prisma.event.update({
      where: { id: eventId },
      data: { status: 'PUBLISHED' },
    });

    return jsonResponse({
      success: true,
      eventId: updatedEvent.id,
      status: updatedEvent.status,
    });
  } catch (err) {
    console.error('Erro na rota aprovar:', err);
    return jsonResponse(
      { message: 'Ocorreu um erro interno ao aprovar o evento.' },
      500,
    );
  }
};
