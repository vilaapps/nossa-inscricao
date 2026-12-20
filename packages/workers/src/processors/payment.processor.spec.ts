import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processPayment, clearPaymentProcessorCaches } from './payment.processor';
import { prisma } from '../services/prisma.service';
import { asaasService } from '../services/asaas.service';
import { getQueue } from '../config/queues';
import { QueueName } from '@syncflow/shared';
import { Job } from 'bullmq';

vi.mock('../config/queues', () => {
  const mockAdd = vi.fn().mockResolvedValue({ id: 'job-id' });
  const mockQueue = { add: mockAdd };
  return {
    getQueue: vi.fn().mockReturnValue(mockQueue),
  };
});

vi.mock('../services/prisma.service', () => {
  return {
    prisma: {
      tenant: {
        findUnique: vi.fn(),
      },
      payment: {
        upsert: vi.fn(),
      },
      registration: {
        update: vi.fn(),
      },
    },
  };
});

vi.mock('../services/asaas.service', () => {
  return {
    asaasService: {
      findCustomer: vi.fn().mockResolvedValue(null),
      createCustomer: vi.fn(),
      findPaymentByExternalReference: vi.fn().mockResolvedValue(null),
      createPayment: vi.fn(),
      getPixQrCode: vi.fn(),
    },
  };
});

describe('Payment Processor', () => {
  const mockEmailQueue = getQueue(QueueName.EMAIL);

  beforeEach(() => {
    vi.clearAllMocks();
    clearPaymentProcessorCaches();
  });

  const createMockJob = (data: any, attemptsMade = 0) => ({ data, attemptsMade }) as Job;

  it('should throw an error if the tenant does not exist', async () => {
    const job = createMockJob({ tenantId: 'ten_none' });
    vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce(null);

    await expect(processPayment(job)).rejects.toThrow(
      'Tenant ten_none not found',
    );
  });

  it('should process payment via PIX, upsert DB record and schedule instructions email', async () => {
    const job = createMockJob({
      registrationId: 'reg_1',
      tenantId: 'ten_1',
      amount: 150.0,
      method: 'PIX',
      customerEmail: 'customer@test.com',
      customerName: 'Astro Customer',
      customerCpf: '123.456.789-00',
    });

    vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce({
      id: 'ten_1',
    } as any);
    vi.mocked(asaasService.createCustomer).mockResolvedValueOnce('cus_123');
    vi.mocked(asaasService.createPayment).mockResolvedValueOnce({
      id: 'pay_asaas_123',
    });
    vi.mocked(asaasService.getPixQrCode).mockResolvedValueOnce({
      payload: 'pix-copia-e-cola-code',
      expirationDate: '2026-06-08T23:59:59.000Z',
    });

    await processPayment(job);

    expect(asaasService.createPayment).toHaveBeenCalledWith({
      customerId: 'cus_123',
      billingType: 'PIX',
      value: 150.0,
      dueDate: expect.any(String),
      externalReference: 'reg_1',
    });

    expect(prisma.payment.upsert).toHaveBeenCalledWith({
      where: { registrationId: 'reg_1' },
      create: {
        tenantId: 'ten_1',
        registrationId: 'reg_1',
        gatewayPaymentId: 'pay_asaas_123',
        amount: 150.0,
        status: 'PENDING',
        method: 'PIX',
        pixQrCode: 'pix-copia-e-cola-code',
        pixExpiration: new Date('2026-06-08T23:59:59.000Z'),
      },
      update: {
        gatewayPaymentId: 'pay_asaas_123',
        status: 'PENDING',
        pixQrCode: 'pix-copia-e-cola-code',
        pixExpiration: new Date('2026-06-08T23:59:59.000Z'),
      },
    });

    expect(mockEmailQueue.add).toHaveBeenCalledWith(
      'send-email',
      expect.objectContaining({
        templateId: 'PAYMENT_PENDING_PIX',
      }),
    );
  });

  it('should process CREDIT_CARD via creditCardToken, persist brand/last4, and confirm when CONFIRMED', async () => {
    const job = createMockJob({
      registrationId: 'reg_1',
      tenantId: 'ten_1',
      amount: 250.0,
      method: 'CREDIT_CARD',
      customerEmail: 'customer@test.com',
      customerName: 'Astro Card Holder',
      customerCpf: null,
      asaasCustomerId: 'cus_pre_tok',
      creditCardToken: 'tok_pci_456',
      creditCardBrand: 'VISA',
      creditCardLast4: '4242',
    });

    vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce({
      id: 'ten_1',
    } as any);
    vi.mocked(asaasService.createPayment).mockResolvedValueOnce({
      id: 'pay_asaas_456',
      status: 'CONFIRMED',
    });

    await processPayment(job);

    expect(asaasService.findCustomer).not.toHaveBeenCalled();
    expect(asaasService.createCustomer).not.toHaveBeenCalled();
    expect(asaasService.createPayment).toHaveBeenCalledWith({
      customerId: 'cus_pre_tok',
      billingType: 'CREDIT_CARD',
      value: 250.0,
      dueDate: expect.any(String),
      externalReference: 'reg_1',
      creditCardToken: 'tok_pci_456',
    });

    expect(prisma.payment.upsert).toHaveBeenCalledWith({
      where: { registrationId: 'reg_1' },
      create: {
        tenantId: 'ten_1',
        registrationId: 'reg_1',
        gatewayPaymentId: 'pay_asaas_456',
        amount: 250.0,
        status: 'PAID',
        method: 'CREDIT_CARD',
        creditCardBrand: 'VISA',
        creditCardLast4: '4242',
      },
      update: {
        gatewayPaymentId: 'pay_asaas_456',
        status: 'PAID',
        creditCardBrand: 'VISA',
        creditCardLast4: '4242',
      },
    });

    expect(prisma.registration.update).toHaveBeenCalledWith({
      where: { id: 'reg_1' },
      data: {
        paymentStatus: 'PAID',
        amountPaid: 250.0,
        status: 'CONFIRMED',
      },
    });
  });

  it('should handle PIX null expirationDate and CREDIT_CARD PENDING or RECEIVED states', async () => {
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue({
      id: 'ten_1',
    } as any);

    // PIX with null expirationDate and existing customer via findCustomer
    vi.mocked(asaasService.findCustomer).mockResolvedValueOnce(
      'cus_existing_123',
    );
    vi.mocked(asaasService.createPayment).mockResolvedValueOnce({
      id: 'pay_pix_null_exp',
    });
    vi.mocked(asaasService.getPixQrCode).mockResolvedValueOnce({
      payload: 'pix-payload-without-exp',
      expirationDate: null as any,
    });

    await processPayment(
      createMockJob({
        registrationId: 'reg_pix',
        tenantId: 'ten_1',
        amount: 100,
        method: 'PIX',
        customerEmail: 'customer@test.com',
        customerName: 'Astro Customer',
        customerCpf: '12345678900',
      }),
    );

    expect(prisma.payment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ pixExpiration: null }),
      }),
    );

    // CREDIT_CARD with RECEIVED status and null brand/last4
    clearPaymentProcessorCaches();
    vi.mocked(asaasService.createCustomer).mockResolvedValueOnce('cus_cc_2');
    vi.mocked(asaasService.createPayment).mockResolvedValueOnce({
      id: 'pay_cc_rec',
      status: 'RECEIVED',
    });

    await processPayment(
      createMockJob({
        registrationId: 'reg_cc_rec',
        tenantId: 'ten_1',
        amount: 200,
        method: 'CREDIT_CARD',
        customerEmail: 'customer@test.com',
        customerName: 'Holder',
        customerCpf: '',
      }),
    );

    expect(prisma.payment.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          status: 'PAID',
          creditCardBrand: null,
          creditCardLast4: null,
        }),
      }),
    );

    // CREDIT_CARD with PENDING status (does not auto-confirm registration)
    vi.mocked(prisma.registration.update).mockClear();
    vi.mocked(asaasService.createPayment).mockResolvedValueOnce({
      id: 'pay_cc_pend',
      status: 'PENDING',
    });

    await processPayment(
      createMockJob({
        registrationId: 'reg_cc_pend',
        tenantId: 'ten_1',
        amount: 200,
        method: 'CREDIT_CARD',
        customerEmail: 'customer@test.com',
        customerName: 'Holder',
        customerCpf: '',
        asaasCustomerId: 'cus_known',
        creditCardToken: 'tok_pend',
      }),
    );

    expect(prisma.registration.update).not.toHaveBeenCalled();
  });

  // deve reutilizar cobrança existente no Asaas em retries para evitar duplicidade
  it('should reuse existing Asaas payment by externalReference on retry attempts', async () => {
    // Arrange
    vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce({ id: 'ten_1' } as any);
    vi.mocked(asaasService.findCustomer).mockResolvedValueOnce('cus_retry_1');
    vi.mocked(asaasService.findPaymentByExternalReference).mockResolvedValueOnce({
      id: 'pay_already_created',
      status: 'PENDING',
    });
    vi.mocked(asaasService.getPixQrCode).mockResolvedValueOnce({
      payload: 'pix-retry-code',
      expirationDate: '2026-12-31T23:59:59.000Z',
    });

    // Act
    await processPayment(
      createMockJob(
        {
          registrationId: 'reg_retry_1',
          tenantId: 'ten_1',
          amount: 120,
          method: 'PIX',
          customerEmail: 'retry@test.com',
          customerName: 'Atleta Retry',
          customerCpf: '52998224725',
        },
        1,
      ),
    );

    // Assert
    expect(asaasService.findPaymentByExternalReference).toHaveBeenCalledWith('reg_retry_1');
    expect(asaasService.createPayment).not.toHaveBeenCalled();
    expect(prisma.payment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ gatewayPaymentId: 'pay_already_created' }),
      }),
    );
  });

  // deve reutilizar cache de tenant e cliente Asaas entre pagamentos e lidar com chave vazia ou cache cheio
  it('should reuse cached tenant and Asaas customer IDs and handle empty key and cache eviction', async () => {
    // Arrange
    vi.mocked(prisma.tenant.findUnique).mockResolvedValue({ id: 'ten_cache' } as any);
    vi.mocked(asaasService.findCustomer).mockResolvedValueOnce('cus_cached_1');
    vi.mocked(asaasService.createPayment).mockResolvedValue({ id: 'pay_cache_1' });
    vi.mocked(asaasService.getPixQrCode).mockResolvedValue({
      payload: 'pix-1',
      expirationDate: '2026-12-31T23:59:59.000Z',
    });

    const baseData = {
      registrationId: 'reg_c1',
      tenantId: 'ten_cache',
      amount: 50,
      method: 'PIX',
      customerEmail: 'cached@test.com',
      customerName: 'Atleta Cache',
      customerCpf: '52998224725',
    };

    // Act: 1ª chamada popula cache; 2ª chamada reutiliza tenant e customer sem consultar novamente
    await processPayment(createMockJob(baseData));
    await processPayment(createMockJob({ ...baseData, registrationId: 'reg_c2' }));

    // Assert
    expect(prisma.tenant.findUnique).toHaveBeenCalledTimes(1);
    expect(asaasService.findCustomer).toHaveBeenCalledTimes(1);

    // Act: chave de cache vazia (sem CPF e sem email)
    vi.mocked(asaasService.createCustomer).mockResolvedValueOnce('cus_nokey');
    await processPayment(
      createMockJob({
        ...baseData,
        registrationId: 'reg_nokey',
        customerCpf: '',
        customerEmail: '',
      }),
    );
    expect(asaasService.createCustomer).toHaveBeenCalledTimes(1);

    // Act: expiração por TTL (entrada existente expira e força nova busca)
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1_000_000);
    vi.mocked(asaasService.findCustomer).mockResolvedValueOnce('cus_ttl_1');
    await processPayment(
      createMockJob({
        ...baseData,
        registrationId: 'reg_ttl_seed',
        customerCpf: '11144477735',
      }),
    );
    nowSpy.mockReturnValue(1_000_000 + 31 * 60 * 1000);
    vi.mocked(asaasService.findCustomer).mockResolvedValueOnce('cus_ttl_2');
    await processPayment(
      createMockJob({
        ...baseData,
        registrationId: 'reg_ttl_expired',
        customerCpf: '11144477735',
      }),
    );

    // Act: despejo acima de MAX_CACHE_ENTRIES
    for (let i = 0; i < 5001; i++) {
      vi.mocked(asaasService.createPayment).mockResolvedValueOnce({ id: `pay_ev_${i}` });
      await processPayment(
        createMockJob({
          ...baseData,
          registrationId: `reg_ev_${i}`,
          customerCpf: String(10000000000 + i),
          asaasCustomerId: `cus_${i}`,
          method: 'CREDIT_CARD',
          creditCardToken: 'tok_1',
        }),
      );
    }

    expect(asaasService.findCustomer).toHaveBeenCalledTimes(4);
    nowSpy.mockRestore();
  });
});
