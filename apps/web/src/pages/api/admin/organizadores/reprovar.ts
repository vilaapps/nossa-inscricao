import type { APIRoute } from 'astro';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  jsonResponse,
} from '../../../../lib/server/auth-guard';

export const POST: APIRoute = async ({ request, locals }) => {
  const adminUser = await getOrSyncAuthenticatedUser(locals);

  if (!adminUser) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (adminUser.role !== 'ADMIN') {
    return jsonResponse(
      { message: 'Acesso negado. Apenas administradores podem reprovar parceiros.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const requestId =
      typeof body?.requestId === 'string' ? body.requestId.trim() : '';
    const reason =
      typeof body?.reason === 'string' ? body.reason.trim() : '';

    if (!requestId || !reason) {
      return jsonResponse(
        { message: 'requestId e reason (motivo) são obrigatórios.' },
        400,
      );
    }

    const orgRequest = await prisma.organizerRequest.findUnique({
      where: { id: requestId },
    });

    if (!orgRequest) {
      return jsonResponse(
        { message: 'Solicitação de organizador não encontrada.' },
        404,
      );
    }

    if (orgRequest.status !== 'PENDING') {
      return jsonResponse(
        { message: 'Apenas solicitações pendentes podem ser reprovadas.' },
        400,
      );
    }

    await prisma.organizerRequest.update({
      where: { id: requestId },
      data: {
        status: 'REJECTED',
        rejectionReason: reason.slice(0, 500),
        reviewedBy: adminUser.id,
        reviewedAt: new Date(),
      },
    });

    return jsonResponse({
      success: true,
      requestId,
      status: 'REJECTED',
    });
  } catch (err) {
    console.error('[RejectOrganizer] Erro ao reprovar parceiro:', err);
    return jsonResponse(
      { message: 'Erro interno ao reprovar parceiro organizador.' },
      500,
    );
  }
};
