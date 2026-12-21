import type { APIRoute } from 'astro';
import {
  isPlatformTenant,
  validateExternalWalletId,
} from '@syncflow/shared';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  checkWebRateLimit,
  jsonResponse,
} from '../../../../lib/server/auth-guard';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' || !user.tenantId) {
    return jsonResponse(
      {
        message:
          'Acesso negado. Apenas organizadores aprovados podem vincular um Wallet ID.',
      },
      403,
    );
  }

  if (isPlatformTenant(user.tenantId)) {
    return jsonResponse(
      { message: 'A conta principal da plataforma não utiliza Wallet externa.' },
      400,
    );
  }

  const rate = checkWebRateLimit(`wallet-link:${user.tenantId}`, 10, 600_000);
  if (!rate.allowed) {
    return jsonResponse(
      { message: 'Muitas tentativas. Aguarde alguns minutos.' },
      429,
    );
  }

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: user.tenantId },
    });

    if (!tenant || tenant.deletedAt) {
      return jsonResponse({ message: 'Organização não encontrada.' }, 404);
    }

    if (tenant.asaasAccountMode === 'SUBACCOUNT' && tenant.asaasAccountId) {
      return jsonResponse(
        {
          message:
            'Sua organização já possui uma subconta Asaas gerenciada. Contate o administrador para alterar.',
        },
        409,
      );
    }

    const body = await request.json();
    const walletCheck = validateExternalWalletId(
      body?.walletId,
      process.env.ASAAS_MAIN_WALLET_ID,
    );

    if (!walletCheck.valid || !walletCheck.normalized) {
      return jsonResponse({ message: walletCheck.error }, 400);
    }

    const conflict = await prisma.tenant.findFirst({
      where: {
        asaasWalletId: walletCheck.normalized,
        NOT: { id: tenant.id },
      },
    });

    if (conflict) {
      return jsonResponse(
        {
          message:
            'Este Wallet ID já está vinculado a outra organização na plataforma.',
        },
        409,
      );
    }

    const updated = await prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        asaasWalletId: walletCheck.normalized,
        asaasAccountMode: 'EXTERNAL_WALLET',
        asaasAccountStatus: 'AWAITING_APPROVAL',
        asaasConfiguredAt: new Date(),
      },
    });

    return jsonResponse({
      success: true,
      tenantId: updated.id,
      asaasWalletId: updated.asaasWalletId,
      asaasAccountMode: updated.asaasAccountMode,
      asaasAccountStatus: updated.asaasAccountStatus,
      message:
        'Wallet ID enviado para validação do administrador! Após confirmação, seus eventos pagos poderão ser publicados.',
    });
  } catch (err) {
    console.error('[LinkWallet] Erro ao vincular walletId:', err);
    return jsonResponse(
      { message: 'Erro interno ao vincular Wallet ID.' },
      500,
    );
  }
};
