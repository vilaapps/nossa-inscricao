import type { APIRoute } from 'astro';
import {
  isPlatformTenant,
  validateSubaccountPayload,
} from '@syncflow/shared';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  checkWebRateLimit,
  jsonResponse,
} from '../../../../lib/server/auth-guard';
import { createAsaasSubaccount } from '../../../../lib/server/asaas-accounts';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' || !user.tenantId) {
    return jsonResponse(
      {
        message:
          'Acesso negado. Apenas organizadores aprovados com organização vinculada podem criar subconta.',
      },
      403,
    );
  }

  if (isPlatformTenant(user.tenantId)) {
    return jsonResponse(
      {
        message:
          'A organização principal da plataforma não utiliza subconta externa.',
      },
      400,
    );
  }

  const rate = checkWebRateLimit(`subaccount-create:${user.tenantId}`, 5, 600_000);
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

    if (tenant.asaasAccountId) {
      return jsonResponse(
        {
          message:
            'Sua organização já possui uma subconta Asaas vinculada.',
        },
        409,
      );
    }

    if (tenant.asaasWalletId && tenant.asaasAccountStatus === 'APPROVED') {
      return jsonResponse(
        {
          message:
            'Sua organização já possui uma conta de recebimento aprovada. Contate o suporte para alterações.',
        },
        409,
      );
    }

    const body = await request.json();
    const validation = validateSubaccountPayload({
      ...body,
      name: body?.name || tenant.name,
      email: body?.email || user.email,
    });

    if (!validation.valid || !validation.normalized) {
      return jsonResponse({ message: validation.errors.join(' ') }, 400);
    }

    const created = await createAsaasSubaccount(validation.normalized);

    const updatedTenant = await prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        asaasAccountId: created.id,
        asaasWalletId: created.walletId,
        asaasAccountMode: 'SUBACCOUNT',
        asaasAccountStatus: 'PENDING',
        asaasCommercialInfoStatus: 'PENDING',
        asaasDocumentationStatus: 'PENDING',
        asaasBankAccountStatus: 'PENDING',
        asaasCommercialInfoExpiring: false,
        asaasCommercialInfoExpired: false,
        asaasCpfCnpj: created.cpfCnpj,
        asaasEmail: created.email,
        asaasAccountNumber: created.accountNumber ?? undefined,
        asaasConfiguredAt: new Date(),
      },
    });

    return jsonResponse(
      {
        success: true,
        tenantId: updatedTenant.id,
        asaasAccountId: updatedTenant.asaasAccountId,
        asaasWalletId: updatedTenant.asaasWalletId,
        asaasAccountMode: updatedTenant.asaasAccountMode,
        asaasAccountStatus: updatedTenant.asaasAccountStatus,
        webhookRegistered: created.webhookRegistered,
        message:
          'Subconta Asaas criada! Verifique o e-mail informado para definir sua senha e enviar os documentos no Asaas.',
      },
      201,
    );
  } catch (err: any) {
    console.error('[CreateSubaccount] Erro ao criar subconta Asaas:', err);
    return jsonResponse(
      {
        message:
          err?.message ||
          'Não foi possível criar a subconta Asaas no momento.',
      },
      502,
    );
  }
};
