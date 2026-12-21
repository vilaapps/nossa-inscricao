import { Job } from 'bullmq';
import { prisma } from '../services/prisma.service';
import { getQueue } from '../config/queues';
import {
  QueueName,
  RegistrationJobData,
  PaymentJobData,
  EmailJobData,
  calcOrder,
  resolveParticipantFeeRate,
  resolveTenantCommissionRate,
  buildPaymentSplitInstruction,
  generateReceiptCode,
  renderReceiptPdf,
} from '@syncflow/shared';
import { cleanupExpiredRegistrations } from './cleanup-expired-registrations.processor';

const TX_OPTIONS = {
  maxWait: 15_000,
  timeout: 15_000,
};

type PostCommitAction =
  | { kind: 'SKIP' }
  | {
      kind: 'FREE_CONFIRMED';
      to: string;
      userName: string;
      eventTitle: string;
      eventDate: Date;
      eventLocation: string | null;
      eventHasKit: boolean;
      athleteCpf: string;
      athleteBirthDate: Date | null;
      athleteGender: string | null;
      categoryName: string;
      batchName: string;
      shirtSize: string | null;
      receiptCode: string;
    }
  | {
      kind: 'PAID_PENDING';
      paymentJobData: PaymentJobData;
    }
  | {
      kind: 'REJECTED';
      emailJobData: EmailJobData;
    };

// Processador da fila de inscrições concorrentes com locks pessimistas enxutos
export async function processRegistration(
  job: Job<RegistrationJobData>,
): Promise<void> {
  if (job.name === 'cleanup-expired-registrations') {
    await cleanupExpiredRegistrations();
    return;
  }

  const {
    registrationId,
    userId,
    eventId,
    categoryId,
    batchId,
    tenantId,
    couponCode,
  } = job.data;

  // Transação restrita a operações de banco para liberar locks FOR UPDATE o quanto antes
  const postCommitAction: PostCommitAction = await prisma.$transaction(
    async (tx) => {
      // 1. Lock pessimista (SELECT ... FOR UPDATE) nas linhas concorridas do PostgreSQL
      const [event] = await tx.$queryRaw<any[]>`
        SELECT * FROM "Event" WHERE id = ${eventId} FOR UPDATE
      `;
      if (!event) {
        throw new Error(`Event ${eventId} not found`);
      }

      const [category] = await tx.$queryRaw<any[]>`
        SELECT * FROM "Category" WHERE id = ${categoryId} FOR UPDATE
      `;
      if (!category) {
        throw new Error(`Category ${categoryId} not found`);
      }

      const [batch] = await tx.$queryRaw<any[]>`
        SELECT * FROM "Batch" WHERE id = ${batchId} FOR UPDATE
      `;
      if (!batch) {
        throw new Error(`Batch ${batchId} not found`);
      }

      // 2. Localiza a inscrição e seu status atual
      const registration = await tx.registration.findUnique({
        where: { id: registrationId },
        include: { user: true },
      });

      if (!registration) {
        throw new Error(`Registration ${registrationId} not found`);
      }

      // Se já foi processado anteriormente (duplicidade/timeout), ignora
      if (registration.status !== 'QUEUED') {
        return { kind: 'SKIP' };
      }

      // 3. Validação lógica de lote sob lock e de estoque de vagas
      const now = new Date();
      const isEventNotPublished = event.status
        ? event.status !== 'PUBLISHED'
        : false;
      const isEventDatePast = event.date ? now > new Date(event.date) : false;
      const isEventNotStarted = event.registrationOpensAt
        ? now < new Date(event.registrationOpensAt)
        : false;

      const isBatchActive = batch.active !== false;
      const isBatchNotStarted =
        batch.type === 'DATE' && batch.startDate
          ? now < new Date(batch.startDate)
          : false;
      const isBatchDateExpired =
        batch.type === 'DATE' && batch.endDate
          ? now > new Date(batch.endDate)
          : false;
      const isBatchSoldOut =
        batch.maxQuantity !== null && batch.maxQuantity !== undefined
          ? batch.soldQuantity >= batch.maxQuantity
          : false;
      const isBatchAvailable =
        isBatchActive &&
        !isBatchNotStarted &&
        !isBatchDateExpired &&
        !isBatchSoldOut;

      const isEventAvailable =
        !isEventNotPublished &&
        !isEventDatePast &&
        !isEventNotStarted &&
        event.availableSlots > 0;
      const isCategoryAvailable = category.availableSlots > 0;

      if (isEventAvailable && isCategoryAvailable && isBatchAvailable) {
        // 3.1 Carrega Tenant e valida cupom (somente consulta antes de deduzir estoque)
        const tenant = tx.tenant
          ? await tx.tenant.findUnique({ where: { id: tenantId } })
          : null;

        let coupon: any = null;
        let couponId: string | null = null;

        if (couponCode) {
          coupon = await tx.coupon.findFirst({
            where: {
              eventId,
              code: couponCode,
              active: true,
              OR: [{ validUntil: null }, { validUntil: { gte: now } }],
            },
          });

          if (
            coupon &&
            (coupon.maxUses === null || coupon.usedCount < coupon.maxUses)
          ) {
            couponId = coupon.id;
          } else {
            coupon = null;
          }
        }

        // Cálculo independente das 2 taxas:
        // 1) participantFeeRate (Event.adminFeeRate) -> acrescida ao participante
        // 2) tenantCommissionRate (Tenant.commissionRate) -> retida do organizador no Split
        const participantFeeRate = resolveParticipantFeeRate(event);
        const tenantCommissionRate = resolveTenantCommissionRate(tenant);

        const orderCalc = calcOrder({
          basePrice: Number(batch.price),
          coupon: coupon
            ? {
                code: coupon.code,
                discountType: coupon.discountType as 'PERCENTAGE' | 'FIXED',
                discountValue: Number(coupon.discountValue),
              }
            : null,
          participantFeeRate,
          tenantCommissionRate,
        });

        // Guarda Fail-Closed para pedidos pagos: parceiro sem subconta/wallet APPROVED é rejeitado antes de deduzir vaga
        const splitInstruction = orderCalc.isFree
          ? null
          : buildPaymentSplitInstruction({
              tenant,
              organizerSplitPercent: orderCalc.organizerSplitPercent,
              externalReference: registrationId,
              description: `Repasse ${event.title || 'Evento'}`,
              mainWalletId: process.env.ASAAS_MAIN_WALLET_ID,
            });

        if (splitInstruction && splitInstruction.kind === 'BLOCKED') {
          await tx.registration.update({
            where: { id: registrationId },
            data: { status: 'REJECTED' },
          });

          return {
            kind: 'REJECTED',
            emailJobData: {
              to: registration.user.email,
              subject: 'Inscrição Não Concluída - Pagamentos Indisponíveis',
              templateId: 'REGISTRATION_PAYMENT_UNAVAILABLE',
              tenantId,
              variables: {
                userName: registration.user.name || 'Participante',
                eventName: event.title || 'Evento',
              },
            },
          };
        }

        // 3.2 Dedução atômica de vagas e uso de cupom
        await tx.event.update({
          where: { id: eventId },
          data: { availableSlots: event.availableSlots - 1 },
        });

        await tx.category.update({
          where: { id: categoryId },
          data: { availableSlots: category.availableSlots - 1 },
        });

        await tx.batch.update({
          where: { id: batchId },
          data: { soldQuantity: batch.soldQuantity + 1 },
        });

        if (couponId) {
          await tx.coupon.update({
            where: { id: couponId },
            data: { usedCount: coupon.usedCount + 1 },
          });
        }

        const receiptCode = registration.receiptCode || generateReceiptCode();
        const metadataObj = registration.metadata
          ? (registration.metadata as any)
          : {};
        const updatedMetadata = {
          ...metadataObj,
          subtotal: orderCalc.subtotal,
          participantFeeRate: orderCalc.participantFeeRate,
          participantFee: orderCalc.participantFee,
          adminFee: orderCalc.participantFee,
          commissionRate: orderCalc.tenantCommissionRate,
          tenantCommissionRate: orderCalc.tenantCommissionRate,
          tenantCommissionAmount: orderCalc.tenantCommissionAmount,
          organizerGrossShare: orderCalc.organizerGrossShare,
          platformGrossShare: orderCalc.platformGrossShare,
          organizerSplitPercent: orderCalc.organizerSplitPercent,
          receiptCode,
        };

        // 3.3 Fluxo de Evento Gratuito ou Desconto de 100%
        if (orderCalc.isFree) {
          await tx.registration.update({
            where: { id: registrationId },
            data: {
              status: 'CONFIRMED',
              paymentStatus: 'PAID',
              amountPaid: 0,
              couponId,
              receiptCode,
              metadata: updatedMetadata,
            },
          });

          const rawShirtSize =
            metadataObj.shirtSize ||
            metadataObj.complementaryData?.shirtSize ||
            null;
          return {
            kind: 'FREE_CONFIRMED',
            to: registration.user.email,
            userName: registration.user.name || 'Participante',
            eventTitle: event.title,
            eventDate: event.date,
            eventLocation: event.location,
            eventHasKit: Boolean(event.hasKit),
            athleteCpf: (registration.user as any).cpf || metadataObj.cpf || '',
            athleteBirthDate: registration.athleteBirthDate,
            athleteGender: registration.athleteGender,
            categoryName: category.name,
            batchName: batch.name,
            shirtSize: event.hasKit ? rawShirtSize : null,
            receiptCode,
          };
        }

        // 3.4 Fluxo Pago -> PENDING (enfileiramento ocorre pós-commit)
        await tx.registration.update({
          where: { id: registrationId },
          data: {
            status: 'PENDING',
            amountPaid: orderCalc.total,
            couponId,
            receiptCode,
            metadata: updatedMetadata,
          },
        });

        const method: 'PIX' | 'CREDIT_CARD' =
          metadataObj.paymentMethod === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';

        const paymentJobData: PaymentJobData = {
          registrationId,
          orderId: registrationId,
          userId,
          tenantId,
          amount: orderCalc.total,
          method,
          customerEmail: registration.user.email,
          customerName: registration.user.name || 'Participante',
          customerCpf: metadataObj.cpf || '',
          financialBreakdown: {
            subtotal: orderCalc.subtotal,
            participantFeeRate: orderCalc.participantFeeRate,
            participantFee: orderCalc.participantFee,
            tenantCommissionRate: orderCalc.tenantCommissionRate,
            tenantCommissionAmount: orderCalc.tenantCommissionAmount,
            organizerGrossShare: orderCalc.organizerGrossShare,
            platformGrossShare: orderCalc.platformGrossShare,
            organizerSplitPercent: orderCalc.organizerSplitPercent,
          },
          splitConfig:
            splitInstruction && splitInstruction.kind === 'SPLIT'
              ? splitInstruction.split
              : null,
        };

        if (method === 'CREDIT_CARD' && metadataObj.creditCardToken) {
          paymentJobData.asaasCustomerId = metadataObj.asaasCustomerId;
          paymentJobData.creditCardToken = metadataObj.creditCardToken;
          paymentJobData.creditCardBrand = metadataObj.creditCardBrand || null;
          paymentJobData.creditCardLast4 = metadataObj.creditCardLast4 || null;
        }

        return { kind: 'PAID_PENDING', paymentJobData };
      }

      // 3.5 Vagas Esgotadas ou Lote Encerrado/Não Aberto -> Reprovado
      await tx.registration.update({
        where: { id: registrationId },
        data: {
          status: 'REJECTED',
        },
      });

      const userName = registration.user.name || 'Participante';
      let emailJobData: EmailJobData;

      if (isEventNotStarted || isBatchNotStarted) {
        emailJobData = {
          to: registration.user.email,
          subject: 'Inscrição Não Concluída - Lote Ainda Não Aberto',
          templateId: 'REGISTRATION_BATCH_NOT_STARTED',
          tenantId,
          variables: {
            userName,
            eventName: event.title,
            batchName: batch.name,
          },
        };
      } else if (isBatchDateExpired || isBatchSoldOut) {
        emailJobData = {
          to: registration.user.email,
          subject: 'Inscrição Não Concluída - Lote Encerrado',
          templateId: 'REGISTRATION_BATCH_CLOSED',
          tenantId,
          variables: {
            userName,
            eventName: event.title,
            batchName: batch.name,
          },
        };
      } else {
        emailJobData = {
          to: registration.user.email,
          subject: 'Inscrição Não Concluída - Vagas Esgotadas',
          templateId: 'REGISTRATION_REJECTED_OUT_OF_SLOTS',
          tenantId,
          variables: {
            userName,
            eventName: event.title,
          },
        };
      }

      return { kind: 'REJECTED', emailJobData };
    },
    TX_OPTIONS,
  );

  // 4. Efeitos colaterais (PDF + Redis/BullMQ) executados FORA da transação (locks já liberados)
  if (postCommitAction.kind === 'FREE_CONFIRMED') {
    let attachments: any[] | undefined = undefined;
    try {
      const pdfBuffer = await renderReceiptPdf({
        receiptCode: postCommitAction.receiptCode,
        eventName: postCommitAction.eventTitle,
        eventDate: postCommitAction.eventDate,
        eventLocation: postCommitAction.eventLocation,
        athleteName: postCommitAction.userName,
        athleteCpf: postCommitAction.athleteCpf,
        athleteBirthDate: postCommitAction.athleteBirthDate,
        athleteGender: postCommitAction.athleteGender,
        categoryName: postCommitAction.categoryName,
        batchName: postCommitAction.batchName,
        shirtSize: postCommitAction.shirtSize,
        amountPaid: 0,
        verificationUrl: `${process.env.WEB_URL || 'https://nossainscricao.com.br'}/verificar/${postCommitAction.receiptCode}`,
        issuedAt: new Date(),
      });
      attachments = [
        {
          filename: `comprovante-${postCommitAction.receiptCode}.pdf`,
          content: pdfBuffer.toString('base64'),
        },
      ];
    } catch (pdfErr) {
      console.error(
        `[RegistrationProcessor] Falha ao gerar PDF de comprovante:`,
        pdfErr,
      );
    }

    const emailQueue = getQueue(QueueName.EMAIL);
    const emailJobData: EmailJobData = {
      to: postCommitAction.to,
      subject: `Inscrição Confirmada — ${postCommitAction.eventTitle}`,
      templateId: 'REGISTRATION_CONFIRMED',
      tenantId,
      variables: {
        userName: postCommitAction.userName,
        athleteName: postCommitAction.userName,
        eventName: postCommitAction.eventTitle,
        eventTitle: postCommitAction.eventTitle,
        receiptCode: postCommitAction.receiptCode,
        isFree: 'true',
      },
      attachments,
    };
    await emailQueue.add('send-email', emailJobData);
  } else if (postCommitAction.kind === 'PAID_PENDING') {
    const paymentQueue = getQueue(QueueName.PAYMENT);
    await paymentQueue.add('process-payment', postCommitAction.paymentJobData);
  } else if (postCommitAction.kind === 'REJECTED') {
    const emailQueue = getQueue(QueueName.EMAIL);
    await emailQueue.add('send-email', postCommitAction.emailJobData);
  }
}
