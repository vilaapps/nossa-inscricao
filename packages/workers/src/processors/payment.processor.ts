import { Job } from 'bullmq';
import { prisma } from '../services/prisma.service';
import { asaasService } from '../services/asaas.service';
import { getQueue } from '../config/queues';
import {
  QueueName,
  PaymentJobData,
  EmailJobData,
  isPlatformTenant,
} from '@syncflow/shared';

const CUSTOMER_CACHE_TTL_MS = 30 * 60 * 1000;
const TENANT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 5000;

const asaasCustomerCache = new Map<string, { id: string; expiresAt: number }>();
const verifiedTenantCache = new Map<string, number>();

export function clearPaymentProcessorCaches(): void {
  asaasCustomerCache.clear();
  verifiedTenantCache.clear();
}

function getCustomerCacheKey(cpf: string, email: string): string {
  const cleanCpf = cpf.replace(/\D/g, '');
  return cleanCpf || email.trim().toLowerCase();
}

function getCachedCustomerId(cacheKey: string, now: number): string | null {
  if (!cacheKey) return null;
  const entry = asaasCustomerCache.get(cacheKey);
  if (!entry || now >= entry.expiresAt) {
    asaasCustomerCache.delete(cacheKey);
    return null;
  }
  return entry.id;
}

function setCachedCustomerId(cacheKey: string, id: string, now: number): void {
  if (!cacheKey) return;
  if (asaasCustomerCache.size >= MAX_CACHE_ENTRIES) {
    asaasCustomerCache.clear();
  }
  asaasCustomerCache.set(cacheKey, { id, expiresAt: now + CUSTOMER_CACHE_TTL_MS });
}

// Processador encarregado de criar clientes e emitir cobranças no Asaas (PIX ou Token PCI-DSS) com Split percentual
export async function processPayment(job: Job<PaymentJobData>): Promise<void> {
  const {
    registrationId,
    tenantId,
    amount,
    method,
    customerEmail,
    customerName,
    customerCpf,
    asaasCustomerId: preResolvedCustomerId,
    creditCardToken,
    creditCardBrand,
    creditCardLast4,
    financialBreakdown,
    splitConfig,
  } = job.data;

  const now = Date.now();

  // 1. Valida existência do Tenant (com cache curto para evitar query repetida por pagamento)
  const cachedTenantExpiry = verifiedTenantCache.get(tenantId);
  if (!cachedTenantExpiry || now >= cachedTenantExpiry) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant) {
      throw new Error(`Tenant ${tenantId} not found`);
    }

    verifiedTenantCache.set(tenantId, now + TENANT_CACHE_TTL_MS);
  }

  // 1.5 Guarda Fail-Closed: tenant parceiro com repasse > 0% exige instrução de Split válida
  const requiresPartnerSplit =
    !isPlatformTenant(tenantId) &&
    (financialBreakdown?.organizerSplitPercent ?? 0) > 0;
  if (requiresPartnerSplit && !splitConfig?.walletId) {
    throw new Error(
      `Split configuration required for partner tenant ${tenantId}`,
    );
  }

  // 2. Reutiliza customerId já resolvido (tokenização, cache em memória ou busca/criação no Asaas)
  const cacheKey = getCustomerCacheKey(customerCpf || '', customerEmail || '');
  let asaasCustomerId =
    preResolvedCustomerId ||
    getCachedCustomerId(cacheKey, now) ||
    (await asaasService.findCustomer(customerCpf || '', customerEmail));

  if (!asaasCustomerId) {
    asaasCustomerId = await asaasService.createCustomer({
      name: customerName,
      email: customerEmail,
      cpfCnpj: customerCpf || '',
    });
  }

  setCachedCustomerId(cacheKey, asaasCustomerId, now);

  // Data de vencimento da fatura (1 dia no futuro)
  const dueDateObj = new Date();
  dueDateObj.setDate(dueDateObj.getDate() + 1);
  const dueDate = dueDateObj.toISOString().split('T')[0];

  // 3. Idempotência em retries: reutiliza cobrança já criada no Asaas antes de gerar outra
  const billingType = method === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX';
  let asaasPayment: any = null;

  if ((job.attemptsMade || 0) > 0) {
    asaasPayment = await asaasService.findPaymentByExternalReference(registrationId);
  }

  if (!asaasPayment) {
    asaasPayment = await asaasService.createPayment({
      customerId: asaasCustomerId,
      billingType,
      value: amount,
      dueDate,
      externalReference: registrationId,
      ...(splitConfig ? { split: [splitConfig] } : {}),
      ...(creditCardToken ? { creditCardToken } : {}),
    });
  }

  const firstSplit = Array.isArray(asaasPayment.split)
    ? asaasPayment.split[0]
    : null;
  const splitFields = {
    netAmount:
      typeof asaasPayment.netValue === 'number' ? asaasPayment.netValue : null,
    subtotalAmount: financialBreakdown?.subtotal ?? null,
    participantFeeAmount: financialBreakdown?.participantFee ?? null,
    tenantCommissionAmount: financialBreakdown?.tenantCommissionAmount ?? null,
    organizerGrossAmount: financialBreakdown?.organizerGrossShare ?? null,
    platformGrossAmount: financialBreakdown?.platformGrossShare ?? null,
    splitWalletId: splitConfig?.walletId ?? null,
    splitPercentualValue: splitConfig?.percentualValue ?? null,
    asaasSplitId: firstSplit?.id ?? null,
    splitStatus: splitConfig
      ? firstSplit?.status || 'PENDING'
      : 'NOT_APPLICABLE',
  };

  // 4. Fluxo específico de PIX (busca copia e cola do QRCode)
  if (method === 'PIX') {
    const pixDetails = await asaasService.getPixQrCode(asaasPayment.id);

    await prisma.payment.upsert({
      where: { registrationId },
      create: {
        tenantId,
        registrationId,
        gatewayPaymentId: asaasPayment.id,
        amount,
        status: 'PENDING',
        method: 'PIX',
        pixQrCode: pixDetails.payload,
        pixExpiration: pixDetails.expirationDate
          ? new Date(pixDetails.expirationDate)
          : null,
        ...splitFields,
      },
      update: {
        gatewayPaymentId: asaasPayment.id,
        status: 'PENDING',
        pixQrCode: pixDetails.payload,
        pixExpiration: pixDetails.expirationDate
          ? new Date(pixDetails.expirationDate)
          : null,
        ...splitFields,
      },
    });

    const emailQueue = getQueue(QueueName.EMAIL);
    const emailJobData: EmailJobData = {
      to: customerEmail,
      subject: 'Inscrição Pendente — Copia e Cola PIX',
      templateId: 'PAYMENT_PENDING_PIX',
      tenantId,
      variables: {
        userName: customerName,
        pixQrCode: pixDetails.payload,
        amount: amount.toFixed(2),
      },
    };
    await emailQueue.add('send-email', emailJobData);
  } else {
    // 5. Fluxo específico de Cartão de Crédito via Token
    let status = 'PENDING';
    if (
      asaasPayment.status === 'CONFIRMED' ||
      asaasPayment.status === 'RECEIVED'
    ) {
      status = 'PAID';
    }

    await prisma.payment.upsert({
      where: { registrationId },
      create: {
        tenantId,
        registrationId,
        gatewayPaymentId: asaasPayment.id,
        amount,
        status,
        method: 'CREDIT_CARD',
        creditCardBrand: creditCardBrand ?? null,
        creditCardLast4: creditCardLast4 ?? null,
        ...splitFields,
      },
      update: {
        gatewayPaymentId: asaasPayment.id,
        status,
        creditCardBrand: creditCardBrand ?? null,
        creditCardLast4: creditCardLast4 ?? null,
        ...splitFields,
      },
    });

    if (status === 'PAID') {
      await prisma.registration.update({
        where: { id: registrationId },
        data: {
          paymentStatus: 'PAID',
          amountPaid: amount,
          status: 'CONFIRMED',
        },
      });

      const emailQueue = getQueue(QueueName.EMAIL);
      const emailJobData: EmailJobData = {
        to: customerEmail,
        subject: 'Sua inscrição foi confirmada!',
        templateId: 'PAYMENT_CONFIRMED',
        tenantId,
        variables: {
          userName: customerName,
          eventName: 'Evento',
          amount: amount.toFixed(2),
        },
      };
      await emailQueue.add('send-email', emailJobData);
    }
  }
}
