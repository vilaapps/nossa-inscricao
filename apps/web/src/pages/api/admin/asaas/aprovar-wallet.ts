import type { APIRoute } from 'astro';
import {
  isPlatformTenant,
  validateExternalWalletId,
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
      { message: 'Acesso negado. Exclusivo para administradores.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const tenantId =
      typeof body?.tenantId === 'string' ? body.tenantId.trim() : '';
    const action =
      typeof body?.action === 'string'
        ? body.action.trim().toUpperCase()
        : 'APPROVE';

    if (!tenantId) {
      return jsonResponse({ message: 'tenantId é obrigatório.' }, 400);
    }

    if (isPlatformTenant(tenantId)) {
      return jsonResponse(
        { message: 'A organização da plataforma não usa wallet externa.' },
        400,
      );
    }

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant || tenant.deletedAt) {
      return jsonResponse({ message: 'Organização não encontrada.' }, 404);
    }

    if (action === 'REJECT') {
      const updated = await prisma.tenant.update({
        where: { id: tenantId },
        data: { asaasAccountStatus: 'REJECTED' },
      });
      return jsonResponse({
        success: true,
        tenantId: updated.id,
        asaasAccountStatus: updated.asaasAccountStatus,
      });
    }

    if (action !== 'APPROVE' && action !== 'SET_WALLET') {
      return jsonResponse(
        { message: 'Ação inválida. Use APPROVE, REJECT ou SET_WALLET.' },
        400,
      );
    }

    const candidateWallet =
      typeof body?.walletId === 'string' && body.walletId.trim()
        ? body.walletId.trim()
        : tenant.asaasWalletId;

    const walletCheck = validateExternalWalletId(
      candidateWallet,
      process.env.ASAAS_MAIN_WALLET_ID,
    );

    if (!walletCheck.valid || !walletCheck.normalized) {
      return jsonResponse({ message: walletCheck.error }, 400);
    }

    const conflict = await prisma.tenant.findFirst({
      where: {
        asaasWalletId: walletCheck.normalized,
        NOT: { id: tenantId },
      },
    });

    if (conflict) {
      return jsonResponse(
        { message: 'Este Wallet ID já está em uso por outra organização.' },
        409,
      );
    }

    const updated = await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        asaasWalletId: walletCheck.normalized,
        asaasAccountMode: tenant.asaasAccountId
          ? tenant.asaasAccountMode
          : 'EXTERNAL_WALLET',
        asaasAccountStatus: 'APPROVED',
        asaasConfiguredAt: tenant.asaasConfiguredAt || new Date(),
      },
    });

    return jsonResponse({
      success: true,
      tenantId: updated.id,
      asaasWalletId: updated.asaasWalletId,
      asaasAccountMode: updated.asaasAccountMode,
      asaasAccountStatus: updated.asaasAccountStatus,
    });
  } catch (err) {
    console.error('[AdminApproveWallet] Erro:', err);
    return jsonResponse(
      { message: 'Erro interno ao atualizar status da carteira.' },
      500,
    );
  }
};
