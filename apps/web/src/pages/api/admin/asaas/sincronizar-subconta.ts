import type { APIRoute } from 'astro';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  jsonResponse,
} from '../../../../lib/server/auth-guard';
import { getAsaasSubaccount } from '../../../../lib/server/asaas-accounts';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ADMIN') {
    return jsonResponse(
      { message: 'Acesso negado. Exclusivo para administradores.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const tenantId =
      typeof body?.tenantId === 'string' ? body.tenantId.trim() : '';

    if (!tenantId) {
      return jsonResponse({ message: 'tenantId é obrigatório.' }, 400);
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant || tenant.deletedAt) {
      return jsonResponse({ message: 'Organização não encontrada.' }, 404);
    }

    if (!tenant.asaasAccountId) {
      return jsonResponse(
        {
          message:
            'Esta organização não possui subconta criada via API Asaas para sincronizar.',
        },
        400,
      );
    }

    const remote = await getAsaasSubaccount(tenant.asaasAccountId);

    const updated = await prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        asaasWalletId: remote.walletId || tenant.asaasWalletId,
        asaasEmail: remote.email || tenant.asaasEmail,
        asaasCpfCnpj: remote.cpfCnpj || tenant.asaasCpfCnpj,
        asaasAccountNumber: remote.accountNumber ?? undefined,
        asaasCommercialInfoExpired: Boolean(
          remote.commercialInfoExpiration?.isExpired,
        ),
      },
    });

    return jsonResponse({
      success: true,
      tenantId: updated.id,
      asaasAccountId: updated.asaasAccountId,
      asaasWalletId: updated.asaasWalletId,
      asaasCommercialInfoExpired: updated.asaasCommercialInfoExpired,
      commercialInfoExpiration: remote.commercialInfoExpiration ?? null,
    });
  } catch (err: any) {
    console.error('[SyncSubaccount] Erro ao sincronizar subconta:', err);
    return jsonResponse(
      { message: err?.message || 'Erro ao sincronizar subconta no Asaas.' },
      502,
    );
  }
};
