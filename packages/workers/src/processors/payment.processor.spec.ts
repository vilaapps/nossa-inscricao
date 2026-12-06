import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processPayment } from './payment.processor';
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
      createPayment: vi.fn(),
      getPixQrCode: vi.fn(),
    },
  };
});

describe('Payment Processor', () => {
  const mockEmailQueue = getQueue(QueueName.EMAIL);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createMockJob = (data: any) => ({ data }) as Job;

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
});
