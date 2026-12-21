import type { APIRoute } from 'astro';
import { validateExternalWalletId } from '@syncflow/shared';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  jsonResponse,
} from '../../../../lib/server/auth-guard';
import { updateAsaasPaymentSplit } from '../../../../lib/server/asaas-accounts';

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
    const paymentId =
      typeof body?.paymentId === 'string' ? body.paymentId.trim() : '';

    if (!paymentId) {
      return jsonResponse({ message: 'paymentId é obrigatório.' }, 400);
    }

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: { tenant: true },
    });

    if (!payment || !payment.gatewayPaymentId) {
      return jsonResponse(
        { message: 'Pagamento ou ID da cobrança no Asaas não encontrado.' },
        404,
      );
    }

    const targetWallet =
      payment.splitWalletId || payment.tenant?.asaasWalletId || '';
    const walletCheck = validateExternalWalletId(
      targetWallet,
      process.env.ASAAS_MAIN_WALLET_ID,
    );

    if (!walletCheck.valid || !walletCheck.normalized) {
      return jsonResponse(
        {
          message:
            walletCheck.error ||
            'Wallet ID de destino inválido para reprocessar o Split.',
        },
        400,
      );
    }

    const hasPercent =
      body?.percentualValue !== undefined &&
      body?.percentualValue !== null &&
      String(body.percentualValue).trim() !== '';
    const hasFixed =
      body?.fixedValue !== undefined &&
      body?.fixedValue !== null &&
      String(body.fixedValue).trim() !== '';

    if (hasPercent && hasFixed) {
      return jsonResponse(
        {
          message:
            'Informe apenas percentualValue OU fixedValue para ajustar o Split.',
        },
        400,
      );
    }

    let splitPayload: {
      walletId: string;
      percentualValue?: number;
      fixedValue?: number;
      externalReference: string;
    };

    let nextPercentualValue: number | null =
      payment.splitPercentualValue !== null &&
      payment.splitPercentualValue !== undefined
        ? Number(payment.splitPercentualValue)
        : null;

    if (hasFixed) {
      const fixed = Number(body.fixedValue);
      if (!Number.isFinite(fixed) || fixed <= 0) {
        return jsonResponse(
          { message: 'fixedValue deve ser um valor positivo.' },
          400,
        );
      }
      splitPayload = {
        walletId: walletCheck.normalized,
        fixedValue: Math.round((fixed + Number.EPSILON) * 100) / 100,
        externalReference: payment.registrationId,
      };
      nextPercentualValue = null;
    } else {
      const pct = hasPercent
        ? Number(body.percentualValue)
        : Number(payment.splitPercentualValue ?? 0);
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
        return jsonResponse(
          { message: 'percentualValue deve estar entre 0.0001 e 100.' },
          400,
        );
      }
      const roundedPct = Math.round((pct + Number.EPSILON) * 10000) / 10000;
      splitPayload = {
        walletId: walletCheck.normalized,
        percentualValue: roundedPct,
        externalReference: payment.registrationId,
      };
      nextPercentualValue = roundedPct;
    }

    const asaasResponse = await updateAsaasPaymentSplit(
      payment.gatewayPaymentId,
      [splitPayload],
    );

    const updatedSplit = Array.isArray(asaasResponse?.split)
      ? asaasResponse.split[0]
      : null;

    const updatedPayment = await prisma.payment.update({
      where: { id: payment.id },
      data: {
        splitWalletId: walletCheck.normalized,
        splitPercentualValue: nextPercentualValue,
        asaasSplitId: updatedSplit?.id ?? payment.asaasSplitId,
        splitStatus: updatedSplit?.status || 'PENDING',
        splitCancellationReason: null,
        splitBlockedAt: null,
      },
    });

    await prisma.systemLog.create({
      data: {
        source: 'BACKEND',
        errorData: {
          type: 'ADMIN_SPLIT_REPROCESSED',
          adminUserId: user.id,
          paymentId: payment.id,
          gatewayPaymentId: payment.gatewayPaymentId,
          splitPayload,
        },
      },
    });

    return jsonResponse({
      success: true,
      paymentId: updatedPayment.id,
      splitStatus: updatedPayment.splitStatus,
      asaasSplitId: updatedPayment.asaasSplitId,
    });
  } catch (err: any) {
    console.error('[ReprocessSplit] Erro ao reprocessar split:', err);
    return jsonResponse(
      { message: err?.message || 'Erro ao atualizar o Split no Asaas.' },
      502,
    );
  }
};
