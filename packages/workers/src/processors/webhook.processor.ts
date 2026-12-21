import { Job } from 'bullmq';
import { prisma } from '../services/prisma.service';
import { getQueue } from '../config/queues';
import {
  QueueName,
  WebhookJobData,
  EmailJobData,
  classifyAsaasWebhookEvent,
  generateReceiptCode,
  renderReceiptPdf,
} from '@syncflow/shared';

const TX_OPTIONS = {
  maxWait: 15_000,
  timeout: 15_000,
};

async function updateWebhookEventStatus(
  webhookEventId: string | undefined,
  data: {
    status: string;
    tenantId?: string | null;
    errorMessage?: string | null;
    processedAt?: Date | null;
  },
): Promise<void> {
  if (!webhookEventId || !(prisma as any).webhookEvent?.update) {
    return;
  }
  await (prisma as any).webhookEvent.update({
    where: { id: webhookEventId },
    data,
  });
}

async function handleAccountStatusWebhook(
  event: string,
  payload: Record<string, unknown>,
  webhookEventId?: string,
): Promise<void> {
  const accountObj = payload.account as Record<string, unknown> | undefined;
  const accountId =
    typeof accountObj?.id === 'string' ? accountObj.id.trim() : '';

  if (!accountId) {
    await updateWebhookEventStatus(webhookEventId, {
      status: 'IGNORED',
      processedAt: new Date(),
    });
    return;
  }

  const tenant = await prisma.tenant.findUnique({
    where: { asaasAccountId: accountId },
    include: {
      users: {
        where: { role: 'ORGANIZER', deletedAt: null },
      },
    },
  });

  if (!tenant) {
    await updateWebhookEventStatus(webhookEventId, {
      status: 'IGNORED',
      processedAt: new Date(),
    });
    return;
  }

  const accountStatus = (payload.accountStatus || {}) as Record<string, unknown>;
  const updateData: Record<string, unknown> = {};

  if (typeof accountStatus.commercialInfo === 'string') {
    updateData.asaasCommercialInfoStatus = accountStatus.commercialInfo;
  }
  if (typeof accountStatus.bankAccountInfo === 'string') {
    updateData.asaasBankAccountStatus = accountStatus.bankAccountInfo;
  }
  if (typeof accountStatus.documentation === 'string') {
    updateData.asaasDocumentationStatus = accountStatus.documentation;
  }
  if (typeof accountStatus.general === 'string') {
    updateData.asaasAccountStatus = accountStatus.general;
  }

  if (event === 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRING_SOON') {
    updateData.asaasCommercialInfoExpiring = true;
  } else if (event === 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRED') {
    updateData.asaasCommercialInfoExpired = true;
  } else if (event === 'ACCOUNT_STATUS_COMMERCIAL_INFO_APPROVED') {
    updateData.asaasCommercialInfoExpiring = false;
    updateData.asaasCommercialInfoExpired = false;
  }

  await prisma.tenant.update({
    where: { id: tenant.id },
    data: updateData,
  });

  const emailQueue = getQueue(QueueName.EMAIL);
  const recipients = (tenant.users || []).filter((u: any) => Boolean(u.email));

  if (event === 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED') {
    for (const orgUser of recipients) {
      await emailQueue.add('send-email', {
        to: orgUser.email,
        subject: 'Conta de Recebimento Aprovada — SyncFlow',
        templateId: 'SUBACCOUNT_APPROVED',
        tenantId: tenant.id,
        variables: {
          userName: orgUser.name || tenant.name,
          organizationName: tenant.name,
        },
      } as EmailJobData);
    }
  } else if (event === 'ACCOUNT_STATUS_GENERAL_APPROVAL_REJECTED') {
    for (const orgUser of recipients) {
      await emailQueue.add('send-email', {
        to: orgUser.email,
        subject: 'Ação Necessária: Conta de Recebimento Reprovada — SyncFlow',
        templateId: 'SUBACCOUNT_REJECTED',
        tenantId: tenant.id,
        variables: {
          userName: orgUser.name || tenant.name,
          organizationName: tenant.name,
        },
      } as EmailJobData);
    }
  } else if (
    event === 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRING_SOON' ||
    event === 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRED'
  ) {
    for (const orgUser of recipients) {
      await emailQueue.add('send-email', {
        to: orgUser.email,
        subject:
          'Atenção: Confirmação Anual de Dados Comerciais no Asaas — SyncFlow',
        templateId: 'SUBACCOUNT_COMMERCIAL_INFO_EXPIRING',
        tenantId: tenant.id,
        variables: {
          userName: orgUser.name || tenant.name,
          organizationName: tenant.name,
          statusLabel:
            event === 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRED'
              ? 'EXPIRADA'
              : 'PRÓXIMA DO VENCIMENTO',
        },
      } as EmailJobData);
    }
  }

  await updateWebhookEventStatus(webhookEventId, {
    status: 'DONE',
    tenantId: tenant.id,
    processedAt: new Date(),
  });
}

async function notifyAdminSplitAlert(params: {
  event: string;
  gatewayPaymentId: string;
  tenantId: string;
  eventTitle?: string | null;
  subject: string;
  reason: string;
}): Promise<void> {
  const adminEmail = process.env.SUPER_ADMIN_EMAIL?.trim();
  if (!adminEmail) {
    return;
  }
  const emailQueue = getQueue(QueueName.EMAIL);
  await emailQueue.add('send-email', {
    to: adminEmail,
    subject: params.subject,
    templateId: 'ADMIN_SPLIT_ALERT',
    tenantId: params.tenantId,
    variables: {
      userName: 'Super Admin',
      eventType: params.event,
      gatewayPaymentId: params.gatewayPaymentId,
      eventName: params.eventTitle || 'Evento',
      reason: params.reason,
    },
  } as EmailJobData);
}

async function handlePaymentSplitWebhook(
  event: string,
  payload: Record<string, unknown>,
  webhookEventId?: string,
): Promise<void> {
  const paymentObj = (payload.payment || payload) as Record<string, any>;
  const asaasPaymentId =
    typeof paymentObj?.id === 'string' ? paymentObj.id : '';

  if (!asaasPaymentId) {
    throw new Error('Asaas payment ID not found in split webhook payload');
  }

  const dbPayment = await prisma.payment.findUnique({
    where: { gatewayPaymentId: asaasPaymentId },
    include: {
      registration: {
        include: { event: true },
      },
    },
  });

  if (!dbPayment) {
    throw new Error(
      `Payment record not found for asaasPaymentId ${asaasPaymentId}`,
    );
  }

  const additionalInfo = (payload.additionalInfo || {}) as Record<string, any>;
  const splits = Array.isArray(paymentObj.split) ? paymentObj.split : [];
  const matchedSplit =
    splits.find((s: any) => s?.id === additionalInfo.splitId) ||
    splits[0] ||
    null;

  const resolvedSplitId =
    (typeof additionalInfo.splitId === 'string' && additionalInfo.splitId) ||
    matchedSplit?.id ||
    dbPayment.asaasSplitId ||
    null;

  const netAmountUpdate =
    typeof paymentObj.netValue === 'number'
      ? { netAmount: paymentObj.netValue }
      : {};

  if (event === 'PAYMENT_SPLIT_DONE') {
    await prisma.payment.update({
      where: { id: dbPayment.id },
      data: {
        ...netAmountUpdate,
        asaasSplitId: resolvedSplitId,
        splitStatus: 'DONE',
        splitActualValue:
          typeof matchedSplit?.totalValue === 'number'
            ? matchedSplit.totalValue
            : dbPayment.splitActualValue,
        splitCancellationReason: null,
        splitSettledAt: new Date(),
      },
    });
  } else if (event === 'PAYMENT_SPLIT_CANCELLED') {
    const reason =
      typeof matchedSplit?.cancellationReason === 'string'
        ? matchedSplit.cancellationReason
        : 'CANCELLED_BY_GATEWAY';

    await prisma.payment.update({
      where: { id: dbPayment.id },
      data: {
        ...netAmountUpdate,
        asaasSplitId: resolvedSplitId,
        splitStatus: 'CANCELLED',
        splitCancellationReason: reason,
      },
    });

    await prisma.systemLog.create({
      data: {
        source: 'BACKEND',
        errorData: {
          type: 'PAYMENT_SPLIT_CANCELLED',
          paymentId: dbPayment.id,
          gatewayPaymentId: asaasPaymentId,
          tenantId: dbPayment.tenantId,
          splitId: resolvedSplitId,
          reason,
        },
      },
    });

    await notifyAdminSplitAlert({
      event,
      gatewayPaymentId: asaasPaymentId,
      tenantId: dbPayment.tenantId,
      eventTitle: dbPayment.registration?.event?.title,
      subject: `Alerta Crítico: Split Cancelado (${asaasPaymentId})`,
      reason,
    });
  } else if (event === 'PAYMENT_SPLIT_DIVERGENCE_BLOCK') {
    await prisma.payment.update({
      where: { id: dbPayment.id },
      data: {
        ...netAmountUpdate,
        asaasSplitId: resolvedSplitId,
        splitStatus: 'BLOCKED_BY_VALUE_DIVERGENCE',
        splitBlockedAt: new Date(),
        splitCancellationReason: 'VALUE_DIVERGENCE_BLOCK',
      },
    });

    await prisma.systemLog.create({
      data: {
        source: 'BACKEND',
        errorData: {
          type: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK',
          paymentId: dbPayment.id,
          gatewayPaymentId: asaasPaymentId,
          tenantId: dbPayment.tenantId,
          splitId: resolvedSplitId,
          deadlineBusinessDays: 2,
        },
      },
    });

    await notifyAdminSplitAlert({
      event,
      gatewayPaymentId: asaasPaymentId,
      tenantId: dbPayment.tenantId,
      eventTitle: dbPayment.registration?.event?.title,
      subject: `URGENTE (2 dias úteis): Bloqueio por Divergência de Split (${asaasPaymentId})`,
      reason: 'VALUE_DIVERGENCE_BLOCK (ajustar no Admin em até 2 dias úteis)',
    });
  } else {
    // PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED
    const finalStatus =
      typeof matchedSplit?.status === 'string'
        ? matchedSplit.status
        : 'CANCELLED';

    await prisma.payment.update({
      where: { id: dbPayment.id },
      data: {
        ...netAmountUpdate,
        asaasSplitId: resolvedSplitId,
        splitStatus: finalStatus,
        splitCancellationReason:
          typeof matchedSplit?.cancellationReason === 'string'
            ? matchedSplit.cancellationReason
            : null,
        ...(finalStatus === 'DONE' ? { splitSettledAt: new Date() } : {}),
      },
    });
  }

  await updateWebhookEventStatus(webhookEventId, {
    status: 'DONE',
    tenantId: dbPayment.tenantId,
    processedAt: new Date(),
  });
}

// Processador encarregado de sincronizar o banco com os webhooks do Asaas (Cobranças, Splits e Subcontas)
export async function processWebhook(job: Job<WebhookJobData>): Promise<void> {
  const { provider, event, payload, webhookEventId } = job.data;

  if (provider !== 'asaas') {
    return;
  }

  await updateWebhookEventStatus(webhookEventId, { status: 'PROCESSING' });

  try {
    const family = classifyAsaasWebhookEvent(event);

    if (family === 'ACCOUNT_STATUS') {
      await handleAccountStatusWebhook(event, payload, webhookEventId);
      return;
    }

    if (family === 'PAYMENT_SPLIT') {
      await handlePaymentSplitWebhook(event, payload, webhookEventId);
      return;
    }

    if (family === 'UNKNOWN') {
      await updateWebhookEventStatus(webhookEventId, {
        status: 'IGNORED',
        processedAt: new Date(),
      });
      return;
    }

    // Família PAYMENT: extrai o ID do pagamento do Asaas de forma resiliente
    const paymentObj = payload.payment ? (payload.payment as any) : payload;
    const asaasPaymentId = paymentObj.id as string;

    if (!asaasPaymentId) {
      throw new Error('Asaas payment ID not found in webhook payload');
    }

    const dbPayment = await prisma.payment.findUnique({
      where: { gatewayPaymentId: asaasPaymentId },
      include: {
        registration: {
          include: {
            user: true,
            event: true,
            category: true,
            batch: true,
          },
        },
      },
    });

    if (!dbPayment) {
      throw new Error(
        `Payment record not found for asaasPaymentId ${asaasPaymentId}`,
      );
    }

    const emailQueue = getQueue(QueueName.EMAIL);
    const firstSplit = Array.isArray(paymentObj.split)
      ? paymentObj.split[0]
      : null;
    const gatewaySyncData: Record<string, unknown> = {};
    if (typeof paymentObj.netValue === 'number') {
      gatewaySyncData.netAmount = paymentObj.netValue;
    }
    if (firstSplit?.id) {
      gatewaySyncData.asaasSplitId = firstSplit.id;
    }

    // 1. CONFIRMAÇÃO DO PAGAMENTO
    if (event === 'PAYMENT_RECEIVED' || event === 'PAYMENT_CONFIRMED') {
      if (dbPayment.status !== 'PAID') {
        const receiptCode =
          dbPayment.registration.receiptCode || generateReceiptCode();

        await prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: dbPayment.id },
            data: { status: 'PAID', ...gatewaySyncData },
          });

          await tx.registration.update({
            where: { id: dbPayment.registrationId },
            data: {
              status: 'CONFIRMED',
              paymentStatus: 'PAID',
              receiptCode,
            },
          });
        }, TX_OPTIONS);

        let attachments: any[] | undefined = undefined;
        try {
          const metadata = (dbPayment.registration.metadata as any) || {};
          const rawShirtSize =
            metadata.shirtSize || metadata.complementaryData?.shirtSize || null;
          const pdfBuffer = await renderReceiptPdf({
            receiptCode,
            eventName: dbPayment.registration.event.title,
            eventDate: dbPayment.registration.event.date,
            eventLocation: dbPayment.registration.event.location,
            athleteName: dbPayment.registration.user.name || 'Participante',
            athleteCpf:
              (dbPayment.registration.user as any).cpf || metadata.cpf || '',
            athleteBirthDate: dbPayment.registration.athleteBirthDate,
            athleteGender: dbPayment.registration.athleteGender,
            categoryName: dbPayment.registration.category?.name || 'Geral',
            batchName: dbPayment.registration.batch?.name || 'Lote Oficial',
            shirtSize: dbPayment.registration.event.hasKit ? rawShirtSize : null,
            amountPaid: Number(dbPayment.amount || 0),
            verificationUrl: `${process.env.WEB_URL || 'https://nossainscricao.com.br'}/verificar/${receiptCode}`,
            issuedAt: new Date(),
          });
          attachments = [
            {
              filename: `comprovante-${receiptCode}.pdf`,
              content: pdfBuffer.toString('base64'),
            },
          ];
        } catch (pdfErr) {
          console.error(
            `[WebhookProcessor] Falha ao gerar PDF de comprovante:`,
            pdfErr,
          );
        }

        const emailJobData: EmailJobData = {
          to: dbPayment.registration.user.email,
          subject: 'Inscrição Confirmada!',
          templateId: 'REGISTRATION_CONFIRMED',
          tenantId: dbPayment.tenantId,
          variables: {
            userName: dbPayment.registration.user.name || 'Participante',
            eventName: dbPayment.registration.event.title,
          },
          attachments,
        };
        await emailQueue.add('send-email', emailJobData);
      }
      await updateWebhookEventStatus(webhookEventId, {
        status: 'DONE',
        tenantId: dbPayment.tenantId,
        processedAt: new Date(),
      });
      return;
    }

    // 2. EXPIRAÇÃO/ATRASO DO PAGAMENTO
    if (event === 'PAYMENT_OVERDUE' || event === 'PAYMENT_EXPIRED') {
      if (
        dbPayment.registration.status === 'PENDING' ||
        dbPayment.registration.status === 'QUEUED'
      ) {
        await prisma.$transaction(async (tx) => {
          await tx.event.update({
            where: { id: dbPayment.registration.eventId },
            data: { availableSlots: { increment: 1 } },
          });

          await tx.category.update({
            where: { id: dbPayment.registration.categoryId },
            data: { availableSlots: { increment: 1 } },
          });

          await tx.batch.update({
            where: { id: dbPayment.registration.batchId },
            data: { soldQuantity: { decrement: 1 } },
          });

          if (dbPayment.registration.couponId) {
            await tx.coupon.update({
              where: { id: dbPayment.registration.couponId },
              data: { usedCount: { decrement: 1 } },
            });
          }

          await tx.payment.update({
            where: { id: dbPayment.id },
            data: {
              status: 'FAILED',
              ...(dbPayment.splitStatus &&
              dbPayment.splitStatus !== 'NOT_APPLICABLE'
                ? { splitStatus: 'CANCELLED', splitCancellationReason: 'PAYMENT_OVERDUE' }
                : {}),
            },
          });

          await tx.registration.update({
            where: { id: dbPayment.registrationId },
            data: {
              status: 'EXPIRED',
              paymentStatus: 'FAILED',
            },
          });
        }, TX_OPTIONS);

        const emailJobData: EmailJobData = {
          to: dbPayment.registration.user.email,
          subject: 'Sua inscrição expirou',
          templateId: 'REGISTRATION_EXPIRED',
          tenantId: dbPayment.tenantId,
          variables: {
            userName: dbPayment.registration.user.name || 'Participante',
            eventName: dbPayment.registration.event.title,
          },
        };
        await emailQueue.add('send-email', emailJobData);
      }
      await updateWebhookEventStatus(webhookEventId, {
        status: 'DONE',
        tenantId: dbPayment.tenantId,
        processedAt: new Date(),
      });
      return;
    }

    // 3. REEMBOLSO DO PAGAMENTO (PAYMENT_REFUNDED)
    if (
      dbPayment.registration.status === 'CONFIRMED' ||
      dbPayment.registration.status === 'PENDING'
    ) {
      await prisma.$transaction(async (tx) => {
        await tx.event.update({
          where: { id: dbPayment.registration.eventId },
          data: { availableSlots: { increment: 1 } },
        });

        await tx.category.update({
          where: { id: dbPayment.registration.categoryId },
          data: { availableSlots: { increment: 1 } },
        });

        await tx.batch.update({
          where: { id: dbPayment.registration.batchId },
          data: { soldQuantity: { decrement: 1 } },
        });

        if (dbPayment.registration.couponId) {
          await tx.coupon.update({
            where: { id: dbPayment.registration.couponId },
            data: { usedCount: { decrement: 1 } },
          });
        }

        await tx.payment.update({
          where: { id: dbPayment.id },
          data: {
            status: 'REFUNDED',
            ...(dbPayment.splitStatus &&
            dbPayment.splitStatus !== 'NOT_APPLICABLE'
              ? { splitStatus: 'REFUNDED', splitCancellationReason: 'PAYMENT_REFUNDED' }
              : {}),
          },
        });

        await tx.registration.update({
          where: { id: dbPayment.registrationId },
          data: {
            status: 'CANCELLED',
            paymentStatus: 'REFUNDED',
          },
        });
      }, TX_OPTIONS);

      const emailJobData: EmailJobData = {
        to: dbPayment.registration.user.email,
        subject: 'Inscrição Cancelada e Reembolsada',
        templateId: 'REGISTRATION_REFUNDED',
        tenantId: dbPayment.tenantId,
        variables: {
          userName: dbPayment.registration.user.name || 'Participante',
          eventName: dbPayment.registration.event.title,
        },
      };
      await emailQueue.add('send-email', emailJobData);
    }

    await updateWebhookEventStatus(webhookEventId, {
      status: 'DONE',
      tenantId: dbPayment.tenantId,
      processedAt: new Date(),
    });
  } catch (err: any) {
    await updateWebhookEventStatus(webhookEventId, {
      status: 'FAILED',
      errorMessage: err?.message || 'Unknown webhook error',
    });
    throw err;
  }
}
