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
      { message: 'Acesso negado. Apenas administradores podem alterar comissões.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const { tenantId, commissionRate } = body || {};

    if (!tenantId || commissionRate === undefined) {
      return jsonResponse(
        { message: 'tenantId e commissionRate são obrigatórios.' },
        400,
      );
    }

    const rate = parseFloat(String(commissionRate));
    if (isNaN(rate) || rate < 0 || rate > 100) {
      return jsonResponse(
        { message: 'A taxa de comissão deve ser um número entre 0 e 100.' },
        400,
      );
    }

    const updatedTenant = await prisma.tenant.update({
      where: { id: tenantId },
      data: { commissionRate: rate },
    });

    return jsonResponse({
      success: true,
      tenantId: updatedTenant.id,
      commissionRate: Number(updatedTenant.commissionRate),
    });
  } catch (err) {
    console.error('Erro na rota comissao:', err);
    return jsonResponse(
      { message: 'Ocorreu um erro interno ao atualizar a comissão.' },
      500,
    );
  }
};
