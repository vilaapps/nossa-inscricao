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
      { message: 'Acesso negado. Apenas administradores podem aprovar parceiros.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const requestId =
      typeof body?.requestId === 'string' ? body.requestId.trim() : '';

    if (!requestId) {
      return jsonResponse({ message: 'requestId é obrigatório.' }, 400);
    }

    const orgRequest = await prisma.organizerRequest.findUnique({
      where: { id: requestId },
      include: { user: true },
    });

    if (!orgRequest) {
      return jsonResponse(
        { message: 'Solicitação de organizador não encontrada.' },
        404,
      );
    }

    if (orgRequest.status !== 'PENDING') {
      return jsonResponse(
        { message: 'Apenas solicitações pendentes podem ser aprovadas.' },
        400,
      );
    }

    const tenantId = `tenant-${crypto.randomUUID()}`;

    await prisma.$transaction(async (tx) => {
      await tx.tenant.create({
        data: {
          id: tenantId,
          name: orgRequest.organizationName,
          commissionRate: 10.0,
        },
      });

      await tx.user.update({
        where: { id: orgRequest.userId },
        data: {
          role: 'ORGANIZER',
          tenantId,
          metadata: {
            cpfCnpj: orgRequest.cpfCnpj,
          },
        },
      });

      await tx.organizerRequest.update({
        where: { id: requestId },
        data: {
          status: 'APPROVED',
          rejectionReason: null,
          reviewedBy: adminUser.id,
          reviewedAt: new Date(),
        },
      });
    });

    return jsonResponse({
      success: true,
      requestId,
      tenantId,
      status: 'APPROVED',
    });
  } catch (err) {
    console.error('[ApproveOrganizer] Erro ao aprovar parceiro:', err);
    return jsonResponse(
      { message: 'Erro interno ao aprovar parceiro organizador.' },
      500,
    );
  }
};
