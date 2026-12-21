import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processRegistration } from './registration.processor';
import { prisma } from '../services/prisma.service';
import { getQueue } from '../config/queues';
import { QueueName, PLATFORM_TENANT_ID } from '@syncflow/shared';
import { Job } from 'bullmq';
import { cleanupExpiredRegistrations } from './cleanup-expired-registrations.processor';

const APPROVED_WALLET = '48548710-9baa-4ec1-a11f-9010193527c6';

const APPROVED_TENANT = {
  id: 'ten_1',
  commissionRate: 10.0,
  asaasAccountStatus: 'APPROVED',
  asaasWalletId: APPROVED_WALLET,
};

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
      $transaction: vi.fn(),
    },
  };
});

vi.mock('./cleanup-expired-registrations.processor', () => {
  return {
    cleanupExpiredRegistrations: vi.fn().mockResolvedValue(undefined),
  };
});

describe('Registration Processor', () => {
  const mockQueue = getQueue(QueueName.PAYMENT);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createMockJob = (data: any) => ({ data }) as Job;

  it('should delegate to cleanupExpiredRegistrations if job name matches', async () => {
    const job = { name: 'cleanup-expired-registrations', data: {} } as Job;
    await processRegistration(job);
    expect(cleanupExpiredRegistrations).toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('should throw when event, category, batch, or registration is not found', async () => {
    const job = createMockJob({
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      registrationId: 'reg_1',
    });

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({ $queryRaw: vi.fn().mockResolvedValueOnce([]) } as any),
    );
    await expect(processRegistration(job)).rejects.toThrow(
      'Event evt_1 not found',
    );

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1' }])
          .mockResolvedValueOnce([]),
      } as any),
    );
    await expect(processRegistration(job)).rejects.toThrow(
      'Category cat_1 not found',
    );

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1' }])
          .mockResolvedValueOnce([{ id: 'cat_1' }])
          .mockResolvedValueOnce([]),
      } as any),
    );
    await expect(processRegistration(job)).rejects.toThrow(
      'Batch bat_1 not found',
    );

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1' }])
          .mockResolvedValueOnce([{ id: 'cat_1' }])
          .mockResolvedValueOnce([{ id: 'bat_1' }]),
        registration: { findUnique: vi.fn().mockResolvedValueOnce(null) },
      } as any),
    );
    await expect(processRegistration(job)).rejects.toThrow(
      'Registration reg_1 not found',
    );
  });

  it('should return early if registration status is not QUEUED', async () => {
    const job = createMockJob({
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      registrationId: 'reg_1',
    });

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1' }])
          .mockResolvedValueOnce([{ id: 'cat_1' }])
          .mockResolvedValueOnce([{ id: 'bat_1' }]),
        registration: {
          findUnique: vi
            .fn()
            .mockResolvedValueOnce({ id: 'reg_1', status: 'PENDING' }),
        },
      } as any),
    );

    await processRegistration(job);
    expect(mockQueue.add).not.toHaveBeenCalled();
  });

  it('should approve paid PIX registration with 2 independent fees (Event 5% + Tenant 10%) and splitConfig 85.7143%', async () => {
    const job = createMockJob({
      registrationId: 'reg_split_2fees',
      userId: 'usr_1',
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      tenantId: 'ten_1',
    });

    const mockEvent = {
      id: 'evt_1',
      availableSlots: 10,
      title: 'Corrida Ficticia',
      adminFeeRate: 5.0,
    };
    const mockCategory = { id: 'cat_1', availableSlots: 5 };
    const mockBatch = {
      id: 'bat_1',
      price: 100.0,
      maxQuantity: 20,
      soldQuantity: 10,
    };
    const mockReg = {
      id: 'reg_split_2fees',
      status: 'QUEUED',
      metadata: { paymentMethod: 'PIX', cpf: '12345678900' },
      user: { email: 'participant@test.com', name: 'John Doe' },
    };

    const updateEventSpy = vi.fn();
    const updateCategorySpy = vi.fn();
    const updateBatchSpy = vi.fn();
    const updateRegSpy = vi.fn();

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([mockEvent])
          .mockResolvedValueOnce([mockCategory])
          .mockResolvedValueOnce([mockBatch]),
        tenant: {
          findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT),
        },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce(mockReg),
          update: updateRegSpy,
        },
        event: { update: updateEventSpy },
        category: { update: updateCategorySpy },
        batch: { update: updateBatchSpy },
      } as any),
    );

    await processRegistration(job);

    expect(updateEventSpy).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { availableSlots: 9 },
    });
    expect(updateCategorySpy).toHaveBeenCalledWith({
      where: { id: 'cat_1' },
      data: { availableSlots: 4 },
    });
    expect(updateBatchSpy).toHaveBeenCalledWith({
      where: { id: 'bat_1' },
      data: { soldQuantity: 11 },
    });
    expect(updateRegSpy).toHaveBeenCalledWith({
      where: { id: 'reg_split_2fees' },
      data: {
        status: 'PENDING',
        amountPaid: 105.0,
        couponId: null,
        receiptCode: expect.any(String),
        metadata: {
          paymentMethod: 'PIX',
          cpf: '12345678900',
          subtotal: 100.0,
          participantFeeRate: 5.0,
          participantFee: 5.0,
          adminFee: 5.0,
          commissionRate: 10.0,
          tenantCommissionRate: 10.0,
          tenantCommissionAmount: 10.0,
          organizerGrossShare: 90.0,
          platformGrossShare: 15.0,
          organizerSplitPercent: 85.7143,
          receiptCode: expect.any(String),
        },
      },
    });

    expect(mockQueue.add).toHaveBeenCalledWith('process-payment', {
      registrationId: 'reg_split_2fees',
      orderId: 'reg_split_2fees',
      userId: 'usr_1',
      tenantId: 'ten_1',
      amount: 105.0,
      method: 'PIX',
      customerEmail: 'participant@test.com',
      customerName: 'John Doe',
      customerCpf: '12345678900',
      financialBreakdown: {
        subtotal: 100,
        participantFeeRate: 5,
        participantFee: 5,
        tenantCommissionRate: 10,
        tenantCommissionAmount: 10,
        organizerGrossShare: 90,
        platformGrossShare: 15,
        organizerSplitPercent: 85.7143,
      },
      splitConfig: {
        walletId: APPROVED_WALLET,
        percentualValue: 85.7143,
        externalReference: 'reg_split_2fees',
        description: 'Repasse Corrida Ficticia',
      },
    });
  });

  it('should reject paid registration fail-closed without deducting slots or coupon when partner tenant is not APPROVED', async () => {
    const job = createMockJob({
      registrationId: 'reg_blocked_split',
      userId: 'usr_1',
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      tenantId: 'ten_pending',
      couponCode: 'PROMO10',
    });

    const eventUpdateSpy = vi.fn();
    const couponUpdateSpy = vi.fn();
    const regUpdateSpy = vi.fn();
    const mockEmailQueue = getQueue(QueueName.EMAIL);

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1', availableSlots: 10, title: null }])
          .mockResolvedValueOnce([{ id: 'cat_1', availableSlots: 5 }])
          .mockResolvedValueOnce([{ id: 'bat_1', price: 100, maxQuantity: 20, soldQuantity: 0 }]),
        tenant: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'ten_pending',
            commissionRate: 10,
            asaasAccountStatus: 'PENDING',
            asaasWalletId: APPROVED_WALLET,
          }),
        },
        coupon: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: 'coup_1',
            code: 'PROMO10',
            discountType: 'PERCENTAGE',
            discountValue: 10,
            maxUses: 5,
            usedCount: 0,
          }),
          update: couponUpdateSpy,
        },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_blocked_split',
            status: 'QUEUED',
            metadata: null,
            user: { email: 'blocked@test.com', name: null },
          }),
          update: regUpdateSpy,
        },
        event: { update: eventUpdateSpy },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(job);

    expect(eventUpdateSpy).not.toHaveBeenCalled();
    expect(couponUpdateSpy).not.toHaveBeenCalled();
    expect(regUpdateSpy).toHaveBeenCalledWith({
      where: { id: 'reg_blocked_split' },
      data: { status: 'REJECTED' },
    });
    expect(mockEmailQueue.add).toHaveBeenCalledWith(
      'send-email',
      expect.objectContaining({
        templateId: 'REGISTRATION_PAYMENT_UNAVAILABLE',
        to: 'blocked@test.com',
        variables: { userName: 'Participante', eventName: 'Evento' },
      }),
    );
  });

  it('should allow paid registration for platform tenant without external splitConfig and support missing tx.tenant', async () => {
    const job = createMockJob({
      registrationId: 'reg_plat',
      userId: 'usr_1',
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      tenantId: PLATFORM_TENANT_ID,
    });

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1', availableSlots: 10, title: 'Oficial' }])
          .mockResolvedValueOnce([{ id: 'cat_1', availableSlots: 5 }])
          .mockResolvedValueOnce([{ id: 'bat_1', price: 80, maxQuantity: null, soldQuantity: 0 }]),
        tenant: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: PLATFORM_TENANT_ID,
            commissionRate: 10,
            asaasAccountStatus: 'NOT_CONFIGURED',
            asaasWalletId: null,
          }),
        },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_plat',
            status: 'QUEUED',
            metadata: null,
            user: { email: 'p@test.com', name: null },
          }),
          update: vi.fn(),
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(job);

    expect(mockQueue.add).toHaveBeenCalledWith(
      'process-payment',
      expect.objectContaining({
        registrationId: 'reg_plat',
        amount: 80,
        splitConfig: null,
        customerName: 'Participante',
        customerCpf: '',
      }),
    );

    // Covers branch when tx.tenant is undefined on a free event
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_f', availableSlots: 10, title: 'Free' }])
          .mockResolvedValueOnce([{ id: 'cat_f', availableSlots: 5, name: 'Geral' }])
          .mockResolvedValueOnce([{ id: 'bat_f', price: 0, maxQuantity: null, soldQuantity: 0, name: 'L1' }]),
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_noten',
            status: 'QUEUED',
            metadata: null,
            user: { email: 'f@test.com', name: 'Atleta' },
          }),
          update: vi.fn(),
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({ ...job.data, registrationId: 'reg_noten' }),
    );
  });

  it('should approve CREDIT_CARD token forwarding token metadata and fallback brand/last4', async () => {
    const job = createMockJob({
      registrationId: 'reg_cc_1',
      userId: 'usr_1',
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      tenantId: 'ten_1',
    });

    const mockEvent = { id: 'evt_1', availableSlots: 10, title: 'Corrida' };
    const mockCategory = { id: 'cat_1', availableSlots: 5 };
    const mockBatch = { id: 'bat_1', price: 80.0, maxQuantity: null, soldQuantity: 0 };

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([mockEvent])
          .mockResolvedValueOnce([mockCategory])
          .mockResolvedValueOnce([mockBatch]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_cc_1',
            status: 'QUEUED',
            metadata: {
              paymentMethod: 'CREDIT_CARD',
              asaasCustomerId: 'cus_tok_1',
              creditCardToken: 'tok_pci_safe_999',
              creditCardBrand: 'VISA',
              creditCardLast4: '4242',
            },
            user: { email: 'participant@test.com', name: 'Zezinho' },
          }),
          update: vi.fn(),
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(job);

    expect(mockQueue.add).toHaveBeenCalledWith(
      'process-payment',
      expect.objectContaining({
        method: 'CREDIT_CARD',
        asaasCustomerId: 'cus_tok_1',
        creditCardToken: 'tok_pci_safe_999',
        creditCardBrand: 'VISA',
        creditCardLast4: '4242',
      }),
    );

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([mockEvent])
          .mockResolvedValueOnce([mockCategory])
          .mockResolvedValueOnce([mockBatch]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_cc_2',
            status: 'QUEUED',
            metadata: {
              paymentMethod: 'CREDIT_CARD',
              creditCardToken: 'tok_no_brand',
            },
            user: { email: 'participant@test.com', name: 'Zezinho' },
          }),
          update: vi.fn(),
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({ ...job.data, registrationId: 'reg_cc_2' }),
    );
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      'process-payment',
      expect.objectContaining({
        creditCardToken: 'tok_no_brand',
        creditCardBrand: null,
        creditCardLast4: null,
      }),
    );
  });

  it('should apply percentage coupon, fixed coupon (capped to free), and ignore exhausted coupon', async () => {
    const updateCouponSpy = vi.fn();
    const updateRegSpy = vi.fn();

    // 1. Percentage coupon (20% off 100 = 80; Event 5% = 4 -> total 84; Tenant 10% = 8 -> organizer 72 -> 85.7143%)
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1', availableSlots: 10, title: 'Run', adminFeeRate: 5 }])
          .mockResolvedValueOnce([{ id: 'cat_1', availableSlots: 5 }])
          .mockResolvedValueOnce([{ id: 'bat_1', price: 100, maxQuantity: 20, soldQuantity: 10 }]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        coupon: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: 'coup_20',
            code: 'DESC20',
            discountType: 'PERCENTAGE',
            discountValue: 20,
            maxUses: 10,
            usedCount: 0,
          }),
          update: updateCouponSpy,
        },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_coup_1',
            status: 'QUEUED',
            metadata: { paymentMethod: 'PIX', cpf: '12345678900' },
            user: { email: 'a@test.com', name: 'John' },
          }),
          update: updateRegSpy,
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({
        registrationId: 'reg_coup_1',
        userId: 'usr_1',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        tenantId: 'ten_1',
        couponCode: 'DESC20',
      }),
    );

    expect(updateCouponSpy).toHaveBeenCalledWith({
      where: { id: 'coup_20' },
      data: { usedCount: 1 },
    });
    expect(updateRegSpy).toHaveBeenCalledWith({
      where: { id: 'reg_coup_1' },
      data: expect.objectContaining({
        status: 'PENDING',
        amountPaid: 84,
        couponId: 'coup_20',
      }),
    });

    // 2. Fixed coupon making order free
    const updateFreeRegSpy = vi.fn();
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1', availableSlots: 10, title: 'Run' }])
          .mockResolvedValueOnce([{ id: 'cat_1', availableSlots: 5, name: 'Geral' }])
          .mockResolvedValueOnce([{ id: 'bat_1', price: 30, maxQuantity: null, soldQuantity: 0, name: 'L1' }]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        coupon: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: 'coup_fix',
            code: 'FREE50',
            discountType: 'FIXED',
            discountValue: 50,
            maxUses: null,
            usedCount: 0,
          }),
          update: vi.fn(),
        },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_coup_free',
            status: 'QUEUED',
            metadata: null,
            user: { email: 'a@test.com', name: 'John' },
          }),
          update: updateFreeRegSpy,
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({
        registrationId: 'reg_coup_free',
        userId: 'usr_1',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        tenantId: 'ten_1',
        couponCode: 'FREE50',
      }),
    );

    expect(updateFreeRegSpy).toHaveBeenCalledWith({
      where: { id: 'reg_coup_free' },
      data: expect.objectContaining({
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        amountPaid: 0,
      }),
    });

    // 3. Exhausted coupon ignored
    const updateExhaustedSpy = vi.fn();
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_1', availableSlots: 10, title: 'Run' }])
          .mockResolvedValueOnce([{ id: 'cat_1', availableSlots: 5 }])
          .mockResolvedValueOnce([{ id: 'bat_1', price: 100, maxQuantity: null, soldQuantity: 0 }]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        coupon: {
          findFirst: vi.fn().mockResolvedValueOnce({
            id: 'coup_ex',
            discountType: 'PERCENTAGE',
            discountValue: 20,
            maxUses: 10,
            usedCount: 10,
          }),
        },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_coup_ex',
            status: 'QUEUED',
            metadata: null,
            user: { email: 'a@test.com', name: 'John' },
          }),
          update: updateExhaustedSpy,
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({
        registrationId: 'reg_coup_ex',
        userId: 'usr_1',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        tenantId: 'ten_1',
        couponCode: 'EXHAUSTED',
      }),
    );

    expect(updateExhaustedSpy).toHaveBeenCalledWith({
      where: { id: 'reg_coup_ex' },
      data: expect.objectContaining({ amountPaid: 100, couponId: null }),
    });
  });

  it('should confirm free events with kit/PDF and handle PDF failure gracefully', async () => {
    const mockEmailQueue = getQueue(QueueName.EMAIL);

    // 1. Free with kit + PDF
    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'evt_free',
              availableSlots: 50,
              title: 'Treinão com Kit',
              date: new Date(Date.now() + 86400000 * 30),
              location: 'Parque Central',
              hasKit: true,
            },
          ])
          .mockResolvedValueOnce([{ id: 'cat_free', availableSlots: 50, name: '5KM' }])
          .mockResolvedValueOnce([{ id: 'bat_free', price: 0, maxQuantity: 50, soldQuantity: 0, name: 'Lote 1' }]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_free_kit',
            status: 'QUEUED',
            receiptCode: 'REC-123',
            metadata: { paymentMethod: 'PIX', shirtSize: 'GG', cpf: '12345678900' },
            user: { email: 'free_kit@test.com', name: 'Atleta Kit', cpf: '12345678900' },
            athleteBirthDate: new Date('1990-01-01'),
            athleteGender: 'F',
          }),
          update: vi.fn(),
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({
        registrationId: 'reg_free_kit',
        userId: 'usr_1',
        eventId: 'evt_free',
        categoryId: 'cat_free',
        batchId: 'bat_free',
        tenantId: 'ten_1',
      }),
    );

    expect(mockEmailQueue.add).toHaveBeenCalledWith(
      'send-email',
      expect.objectContaining({
        templateId: 'REGISTRATION_CONFIRMED',
        attachments: expect.any(Array),
      }),
    );

    // 2. Free with PDF error + complementaryData fallback + null name
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sharedModule = await import('@syncflow/shared');
    const renderSpy = vi
      .spyOn(sharedModule, 'renderReceiptPdf')
      .mockRejectedValueOnce(new Error('PDF crashed'));

    vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
      cb({
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'evt_f2', availableSlots: 10, title: 'Treinão', hasKit: true }])
          .mockResolvedValueOnce([{ id: 'cat_f2', availableSlots: 10, name: 'Geral' }])
          .mockResolvedValueOnce([{ id: 'bat_f2', price: 0, maxQuantity: 50, soldQuantity: 0, name: 'L1' }]),
        tenant: { findUnique: vi.fn().mockResolvedValueOnce(APPROVED_TENANT) },
        registration: {
          findUnique: vi.fn().mockResolvedValueOnce({
            id: 'reg_free_err',
            status: 'QUEUED',
            metadata: { complementaryData: { shirtSize: 'M' } },
            user: { email: 'f2@test.com', name: null, cpf: null },
          }),
          update: vi.fn(),
        },
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
      } as any),
    );

    await processRegistration(
      createMockJob({
        registrationId: 'reg_free_err',
        userId: 'usr_1',
        eventId: 'evt_f2',
        categoryId: 'cat_f2',
        batchId: 'bat_f2',
        tenantId: 'ten_1',
      }),
    );

    expect(mockEmailQueue.add).toHaveBeenLastCalledWith(
      'send-email',
      expect.objectContaining({
        to: 'f2@test.com',
        attachments: undefined,
        variables: expect.objectContaining({ athleteName: 'Participante' }),
      }),
    );

    renderSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('should reject registrations for out of slots, expired/sold-out/unstarted batch, past/draft event', async () => {
    const mockEmailQueue = getQueue(QueueName.EMAIL);
    const baseJob = createMockJob({
      registrationId: 'reg_rej',
      userId: 'usr_1',
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      tenantId: 'ten_1',
    });

    const cases = [
      {
        event: { id: 'evt_1', availableSlots: 0, title: 'E1' },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', price: 100, maxQuantity: null, soldQuantity: 0 },
        name: 'John',
        expectedTemplate: 'REGISTRATION_REJECTED_OUT_OF_SLOTS',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1', status: 'DRAFT' },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', price: 100, maxQuantity: null, soldQuantity: 0 },
        name: null,
        expectedTemplate: 'REGISTRATION_REJECTED_OUT_OF_SLOTS',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1', date: new Date(Date.now() - 10000) },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', price: 100, maxQuantity: null, soldQuantity: 0 },
        name: 'John',
        expectedTemplate: 'REGISTRATION_REJECTED_OUT_OF_SLOTS',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1' },
        category: { id: 'cat_1', availableSlots: 0 },
        batch: { id: 'bat_1', price: 100, maxQuantity: null, soldQuantity: 0 },
        name: 'John',
        expectedTemplate: 'REGISTRATION_REJECTED_OUT_OF_SLOTS',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1' },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', name: 'B1', type: 'DATE', endDate: new Date(Date.now() - 10000), price: 50, maxQuantity: null, soldQuantity: 0 },
        name: 'John',
        expectedTemplate: 'REGISTRATION_BATCH_CLOSED',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1' },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', name: 'B1', type: 'QUANTITY', price: 50, maxQuantity: 20, soldQuantity: 20 },
        name: null,
        expectedTemplate: 'REGISTRATION_BATCH_CLOSED',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1' },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', name: 'B1', type: 'DATE', startDate: new Date(Date.now() + 86400000), price: 50, maxQuantity: 20, soldQuantity: 0 },
        name: null,
        expectedTemplate: 'REGISTRATION_BATCH_NOT_STARTED',
      },
      {
        event: { id: 'evt_1', availableSlots: 10, title: 'E1', registrationOpensAt: new Date(Date.now() + 86400000) },
        category: { id: 'cat_1', availableSlots: 5 },
        batch: { id: 'bat_1', name: 'B1', type: 'QUANTITY', price: 50, maxQuantity: 20, soldQuantity: 0 },
        name: 'John',
        expectedTemplate: 'REGISTRATION_BATCH_NOT_STARTED',
      },
    ];

    for (const c of cases) {
      vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb) =>
        cb({
          $queryRaw: vi
            .fn()
            .mockResolvedValueOnce([c.event])
            .mockResolvedValueOnce([c.category])
            .mockResolvedValueOnce([c.batch]),
          registration: {
            findUnique: vi.fn().mockResolvedValueOnce({
              id: 'reg_rej',
              status: 'QUEUED',
              user: { email: 'r@test.com', name: c.name },
            }),
            update: vi.fn(),
          },
        } as any),
      );

      await processRegistration(baseJob);
      expect(mockEmailQueue.add).toHaveBeenLastCalledWith(
        'send-email',
        expect.objectContaining({ templateId: c.expectedTemplate }),
      );
    }
  });

  it('should execute queue side-effects outside prisma.$transaction with 15s timeout options', async () => {
    const callOrder: string[] = [];
    const job = createMockJob({
      registrationId: 'reg_post_commit',
      userId: 'usr_1',
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_1',
      tenantId: 'ten_1',
    });

    vi.mocked(mockQueue.add).mockImplementationOnce(async () => {
      callOrder.push('queue.add');
      return { id: 'job-1' } as any;
    });

    vi.mocked(prisma.$transaction).mockImplementationOnce(
      async (callback: any, options: any) => {
        expect(options).toEqual({ maxWait: 15_000, timeout: 15_000 });
        const tx = {
          $queryRaw: vi
            .fn()
            .mockResolvedValueOnce([
              { id: 'evt_1', title: 'Corrida', status: 'PUBLISHED', availableSlots: 10 },
            ])
            .mockResolvedValueOnce([{ id: 'cat_1', name: '5K', availableSlots: 10 }])
            .mockResolvedValueOnce([
              { id: 'bat_1', name: 'Lote 1', type: 'QUANTITY', soldQuantity: 0, maxQuantity: 10, price: 100 },
            ]),
          event: { update: vi.fn() },
          category: { update: vi.fn() },
          batch: { update: vi.fn() },
          tenant: {
            findUnique: vi.fn().mockResolvedValue({
              ...APPROVED_TENANT,
              commissionRate: 0,
            }),
          },
          registration: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'reg_post_commit',
              status: 'QUEUED',
              user: { email: 'a@b.com', name: 'Atleta' },
              metadata: { paymentMethod: 'PIX', cpf: '12345678900' },
            }),
            update: vi.fn(),
          },
        };
        const res = await callback(tx as any);
        callOrder.push('tx.committed');
        return res;
      },
    );

    await processRegistration(job);
    expect(callOrder).toEqual(['tx.committed', 'queue.add']);
  });
});
