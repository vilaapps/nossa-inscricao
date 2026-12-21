import type { APIRoute } from 'astro';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  hasTenantAccess,
  checkWebRateLimit,
  jsonResponse,
} from '../../../../lib/server/auth-guard';
import { resendAsaasActivationLink } from '../../../../lib/server/asaas-accounts';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' && user.role !== 'ADMIN') {
    return jsonResponse({ message: 'Acesso negado.' }, 403);
  }

  try {
    const body = await request.json().catch(() => ({}));
    const targetTenantId =
      user.role === 'ADMIN' && typeof body?.tenantId === 'string' && body.tenantId.trim()
        ? body.tenantId.trim()
        : user.tenantId;

    if (!targetTenantId || !hasTenantAccess(user, targetTenantId)) {
      return jsonResponse(
        { message: 'Acesso negado para esta organização.' },
        403,
      );
    }

    const rate = checkWebRateLimit(`resend-activation:${targetTenantId}`, 3, 600_000);
    if (!rate.allowed) {
      return jsonResponse(
        { message: 'Muitas tentativas. Aguarde alguns minutos.' },
        429,
      );
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: targetTenantId },
    });

    if (!tenant || tenant.deletedAt) {
      return jsonResponse({ message: 'Organização não encontrada.' }, 404);
    }

    if (tenant.asaasAccountMode !== 'SUBACCOUNT' || !tenant.asaasAccountId) {
      return jsonResponse(
        {
          message:
            'Reenvio de ativação disponível apenas para subcontas Não-BaaS criadas pela plataforma.',
        },
        400,
      );
    }

    if (tenant.asaasAccountStatus === 'APPROVED') {
      return jsonResponse(
        { message: 'Esta subconta já está aprovada no Asaas.' },
        400,
      );
    }

    if (tenant.asaasActivationResentAt) {
      return jsonResponse(
        {
          message:
            'O link de ativação já foi reenviado anteriormente (limite de 1 reenvio imposto pelo Asaas).',
        },
        409,
      );
    }

    await resendAsaasActivationLink(tenant.asaasAccountId);

    const now = new Date();
    await prisma.tenant.update({
      where: { id: tenant.id },
      data: { asaasActivationResentAt: now },
    });

    return jsonResponse({
      success: true,
      tenantId: tenant.id,
      asaasActivationResentAt: now.toISOString(),
      message: 'Link de ativação reenviado para o e-mail da subconta!',
    });
  } catch (err: any) {
    console.error('[ResendActivation] Erro ao reenviar link:', err);
    return jsonResponse(
      { message: err?.message || 'Erro ao reenviar link de ativação.' },
      502,
    );
  }
};
