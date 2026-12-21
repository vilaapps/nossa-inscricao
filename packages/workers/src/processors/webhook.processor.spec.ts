import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { processWebhook } from './webhook.processor';
import { prisma } from '../services/prisma.service';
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
      payment: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      tenant: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      webhookEvent: {
        update: vi.fn(),
      },
      systemLog: {
        create: vi.fn(),
      },
      $transaction: vi.fn(),
    },
  };
});

describe('Webhook Processor', () => {
  const mockEmailQueue = getQueue(QueueName.EMAIL);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const createMockJob = (data: any) => ({ data }) as Job;

  it('should return immediately if provider is not asaas', async () => {
    const job = createMockJob({
      provider: 'other',
      event: 'PAYMENT_RECEIVED',
      payload: {},
    });

    await processWebhook(job);

    expect(prisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it('should mark unknown events as IGNORED and return cleanly without throwing', async () => {
    const job = createMockJob({
      provider: 'asaas',
      event: 'PAYMENT_CREATED',
      payload: { payment: { id: 'pay_asaas_123' } },
      webhookEventId: 'wevt_unknown',
    });

    await processWebhook(job);

    expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
      where: { id: 'wevt_unknown' },
      data: { status: 'PROCESSING' },
    });
    expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
      where: { id: 'wevt_unknown' },
      data: { status: 'IGNORED', processedAt: expect.any(Date) },
    });
    expect(prisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it('should throw and mark WebhookEvent FAILED if payment ID is missing or payment not found', async () => {
    const missingIdJob = createMockJob({
      provider: 'asaas',
      event: 'PAYMENT_RECEIVED',
      payload: { payment: { id: null } },
      webhookEventId: 'wevt_err_1',
    });

    await expect(processWebhook(missingIdJob)).rejects.toThrow(
      'Asaas payment ID not found in webhook payload',
    );
    expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
      where: { id: 'wevt_err_1' },
      data: {
        status: 'FAILED',
        errorMessage: 'Asaas payment ID not found in webhook payload',
      },
    });

    const notFoundJob = createMockJob({
      provider: 'asaas',
      event: 'PAYMENT_RECEIVED',
      payload: { payment: { id: 'pay_asaas_123' } },
      webhookEventId: 'wevt_err_2',
    });
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce(null);

    await expect(processWebhook(notFoundJob)).rejects.toThrow(
      'Payment record not found for asaasPaymentId pay_asaas_123',
    );

    // Covers fallback message when thrown object has no message property
    vi.mocked(prisma.payment.findUnique).mockRejectedValueOnce({});
    await expect(
      processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_RECEIVED',
          payload: { payment: { id: 'pay_raw_err' } },
          webhookEventId: 'wevt_err_3',
        }),
      ),
    ).rejects.toEqual({});
    expect(prisma.webhookEvent.update).toHaveBeenLastCalledWith({
      where: { id: 'wevt_err_3' },
      data: { status: 'FAILED', errorMessage: 'Unknown webhook error' },
    });
  });

  it('should return early if payment status is already PAID on confirmation event', async () => {
    const job = createMockJob({
      provider: 'asaas',
      event: 'PAYMENT_RECEIVED',
      payload: { id: 'pay_asaas_123' },
      webhookEventId: 'wevt_dup_paid',
    });

    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_1',
      tenantId: 'ten_1',
      status: 'PAID',
      registration: {},
    } as any);

    await processWebhook(job);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(mockEmailQueue.add).not.toHaveBeenCalled();
    expect(prisma.webhookEvent.update).toHaveBeenLastCalledWith({
      where: { id: 'wevt_dup_paid' },
      data: { status: 'DONE', tenantId: 'ten_1', processedAt: expect.any(Date) },
    });
  });

  it('should confirm payment syncing netValue & splitId, update registration and send email with PDF', async () => {
    const job = createMockJob({
      provider: 'asaas',
      event: 'PAYMENT_CONFIRMED',
      payload: {
        payment: {
          id: 'pay_asaas_123',
          netValue: 103.01,
          split: [{ id: 'spl_1', status: 'PENDING' }],
        },
      },
      webhookEventId: 'wevt_ok_1',
    });

    const mockPayment = {
      id: 'pay_1',
      registrationId: 'reg_1',
      tenantId: 'ten_1',
      status: 'PENDING',
      amount: 105.0,
      registration: {
        id: 'reg_1',
        eventId: 'evt_1',
        athleteBirthDate: new Date('1990-05-15'),
        athleteGender: 'M',
        metadata: { shirtSize: 'GG' },
        user: { email: 'participant@test.com', name: 'Atleta Full', cpf: '11122233344' },
        event: {
          title: 'Maratona Astro',
          date: new Date('2026-12-01'),
          location: 'Av Paulista',
          hasKit: true,
        },
        category: { name: '42KM' },
        batch: { name: 'Lote VIP' },
      },
    };

    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce(mockPayment as any);
    const updatePaymentSpy = vi.fn();
    const updateRegSpy = vi.fn();
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      return callback({
        payment: { update: updatePaymentSpy },
        registration: { update: updateRegSpy },
      } as any);
    });

    await processWebhook(job);

    expect(updatePaymentSpy).toHaveBeenCalledWith({
      where: { id: 'pay_1' },
      data: { status: 'PAID', netAmount: 103.01, asaasSplitId: 'spl_1' },
    });
    expect(updateRegSpy).toHaveBeenCalledWith({
      where: { id: 'reg_1' },
      data: {
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        receiptCode: expect.any(String),
      },
    });
    expect(mockEmailQueue.add).toHaveBeenCalledWith(
      'send-email',
      expect.objectContaining({
        to: 'participant@test.com',
        templateId: 'REGISTRATION_CONFIRMED',
        attachments: expect.any(Array),
      }),
    );
  });

  it('should confirm payment with fallback metadata and still send email when PDF fails', async () => {
    const job = createMockJob({
      provider: 'asaas',
      event: 'PAYMENT_RECEIVED',
      payload: { payment: { id: 'pay_asaas_pdf_fail' } },
    });

    const mockPayment = {
      id: 'pay_pdf_fail',
      registrationId: 'reg_pdf_fail',
      tenantId: 'ten_1',
      status: 'PENDING',
      amount: null,
      registration: {
        id: 'reg_pdf_fail',
        eventId: 'evt_1',
        receiptCode: 'REC-EXISTING-1',
        metadata: { complementaryData: { shirtSize: 'M' }, cpf: '99988877766' },
        user: { email: 'participant2@test.com', name: null, cpf: null },
        event: { title: 'Corrida das Montanhas', hasKit: false },
        category: null,
        batch: null,
      },
    };

    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce(mockPayment as any);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      return callback({
        payment: { update: vi.fn() },
        registration: { update: vi.fn() },
      } as any);
    });

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sharedModule = await import('@syncflow/shared');
    const renderSpy = vi
      .spyOn(sharedModule, 'renderReceiptPdf')
      .mockRejectedValueOnce(new Error('PDF Kit crashed'));

    await processWebhook(job);

    expect(mockEmailQueue.add).toHaveBeenCalledWith('send-email', {
      to: 'participant2@test.com',
      subject: 'Inscrição Confirmada!',
      templateId: 'REGISTRATION_CONFIRMED',
      tenantId: 'ten_1',
      variables: {
        userName: 'Participante',
        eventName: 'Corrida das Montanhas',
      },
      attachments: undefined,
    });

    renderSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('should cover metadata null fallback on PAYMENT_CONFIRMED', async () => {
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_nometa',
      registrationId: 'reg_nometa',
      tenantId: 'ten_1',
      status: 'PENDING',
      amount: 50,
      registration: {
        id: 'reg_nometa',
        eventId: 'evt_1',
        metadata: null,
        user: { email: 'm@test.com', name: 'Maria', cpf: null },
        event: { title: 'Corrida', date: new Date(), hasKit: true },
        category: null,
        batch: null,
      },
    } as any);
    vi.mocked(prisma.$transaction).mockImplementation(async (cb) =>
      cb({ payment: { update: vi.fn() }, registration: { update: vi.fn() } } as any),
    );

    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_CONFIRMED',
        payload: { payment: { id: 'pay_nometa' } },
      }),
    );

    expect(mockEmailQueue.add).toHaveBeenCalled();
  });

  it('should handle PAYMENT_OVERDUE/EXPIRED (early return, without split, and with split cancellation)', async () => {
    // Already confirmed -> skip
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_1',
      tenantId: 'ten_1',
      registration: { status: 'CONFIRMED' },
    } as any);
    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_OVERDUE',
        payload: { payment: { id: 'pay_1' } },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();

    // Pending with split + coupon
    const updatePaymentSpy = vi.fn();
    const updateCouponSpy = vi.fn();
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_2',
      registrationId: 'reg_2',
      tenantId: 'ten_1',
      splitStatus: 'PENDING',
      registration: {
        status: 'PENDING',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        couponId: 'coup_1',
        user: { email: 'exp@test.com', name: null },
        event: { title: 'Maratona' },
      },
    } as any);
    vi.mocked(prisma.$transaction).mockImplementation(async (cb) =>
      cb({
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
        coupon: { update: updateCouponSpy },
        payment: { update: updatePaymentSpy },
        registration: { update: vi.fn() },
      } as any),
    );

    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_EXPIRED',
        payload: { payment: { id: 'pay_2' } },
      }),
    );

    expect(updateCouponSpy).toHaveBeenCalled();
    expect(updatePaymentSpy).toHaveBeenCalledWith({
      where: { id: 'pay_2' },
      data: {
        status: 'FAILED',
        splitStatus: 'CANCELLED',
        splitCancellationReason: 'PAYMENT_OVERDUE',
      },
    });

    // Queued without split and without coupon
    const updatePaymentNoSplit = vi.fn();
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_3',
      registrationId: 'reg_3',
      tenantId: 'ten_1',
      splitStatus: 'NOT_APPLICABLE',
      registration: {
        status: 'QUEUED',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        couponId: null,
        user: { email: 'exp2@test.com', name: 'Atleta' },
        event: { title: 'Maratona' },
      },
    } as any);
    vi.mocked(prisma.$transaction).mockImplementation(async (cb) =>
      cb({
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
        payment: { update: updatePaymentNoSplit },
        registration: { update: vi.fn() },
      } as any),
    );

    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_OVERDUE',
        payload: { payment: { id: 'pay_3' } },
      }),
    );

    expect(updatePaymentNoSplit).toHaveBeenCalledWith({
      where: { id: 'pay_3' },
      data: { status: 'FAILED' },
    });
  });

  it('should handle PAYMENT_REFUNDED updating splitStatus to REFUNDED when split exists', async () => {
    const updatePaymentSpy = vi.fn();
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_ref_1',
      registrationId: 'reg_ref_1',
      tenantId: 'ten_1',
      splitStatus: 'DONE',
      registration: {
        status: 'CONFIRMED',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        couponId: 'coup_1',
        user: { email: 'ref@test.com', name: null },
        event: { title: 'Maratona' },
      },
    } as any);
    vi.mocked(prisma.$transaction).mockImplementation(async (cb) =>
      cb({
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
        coupon: { update: vi.fn() },
        payment: { update: updatePaymentSpy },
        registration: { update: vi.fn() },
      } as any),
    );

    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_REFUNDED',
        payload: { payment: { id: 'pay_ref_1' } },
      }),
    );

    expect(updatePaymentSpy).toHaveBeenCalledWith({
      where: { id: 'pay_ref_1' },
      data: {
        status: 'REFUNDED',
        splitStatus: 'REFUNDED',
        splitCancellationReason: 'PAYMENT_REFUNDED',
      },
    });

    // PENDING without split + already CANCELLED early skip
    const updatePaymentNoSplit = vi.fn();
    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_ref_2',
      registrationId: 'reg_ref_2',
      tenantId: 'ten_1',
      splitStatus: 'NOT_APPLICABLE',
      registration: {
        status: 'PENDING',
        eventId: 'evt_1',
        categoryId: 'cat_1',
        batchId: 'bat_1',
        couponId: null,
        user: { email: 'ref2@test.com', name: 'John' },
        event: { title: 'Maratona' },
      },
    } as any);
    vi.mocked(prisma.$transaction).mockImplementation(async (cb) =>
      cb({
        event: { update: vi.fn() },
        category: { update: vi.fn() },
        batch: { update: vi.fn() },
        payment: { update: updatePaymentNoSplit },
        registration: { update: vi.fn() },
      } as any),
    );
    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_REFUNDED',
        payload: { payment: { id: 'pay_ref_2' } },
      }),
    );
    expect(updatePaymentNoSplit).toHaveBeenCalledWith({
      where: { id: 'pay_ref_2' },
      data: { status: 'REFUNDED' },
    });

    vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
      id: 'pay_ref_3',
      tenantId: 'ten_1',
      registration: { status: 'CANCELLED' },
    } as any);
    vi.mocked(prisma.$transaction).mockClear();
    await processWebhook(
      createMockJob({
        provider: 'asaas',
        event: 'PAYMENT_REFUNDED',
        payload: { payment: { id: 'pay_ref_3' } },
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('PAYMENT_SPLIT_* webhooks', () => {
    it('throws when split webhook has missing paymentId or payment record is missing', async () => {
      await expect(
        processWebhook(
          createMockJob({
            provider: 'asaas',
            event: 'PAYMENT_SPLIT_DONE',
            payload: {},
          }),
        ),
      ).rejects.toThrow('Asaas payment ID not found in split webhook payload');

      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce(null);
      await expect(
        processWebhook(
          createMockJob({
            provider: 'asaas',
            event: 'PAYMENT_SPLIT_DONE',
            payload: { payment: { id: 'pay_missing_split' } },
          }),
        ),
      ).rejects.toThrow(
        'Payment record not found for asaasPaymentId pay_missing_split',
      );
    });

    it('handles PAYMENT_SPLIT_DONE updating settled split data', async () => {
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_db_1',
        tenantId: 'ten_1',
        asaasSplitId: null,
        splitActualValue: null,
        registration: { event: { title: 'Corrida 10K' } },
      } as any);

      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_DONE',
          webhookEventId: 'wevt_spl_done',
          payload: {
            additionalInfo: { splitId: 'spl_exact_1' },
            payment: {
              id: 'pay_asaas_spl_1',
              netValue: 103.01,
              split: [
                { id: 'spl_other', totalValue: 10 },
                { id: 'spl_exact_1', totalValue: 88.29, status: 'DONE' },
              ],
            },
          },
        }),
      );

      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay_db_1' },
        data: {
          netAmount: 103.01,
          asaasSplitId: 'spl_exact_1',
          splitStatus: 'DONE',
          splitActualValue: 88.29,
          splitCancellationReason: null,
          splitSettledAt: expect.any(Date),
        },
      });

      // Fallback when additionalInfo/split array absent
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_db_2',
        tenantId: 'ten_1',
        asaasSplitId: 'spl_old',
        splitActualValue: 50,
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_DONE',
          payload: { id: 'pay_asaas_spl_2' },
        }),
      );
      expect(prisma.payment.update).toHaveBeenLastCalledWith({
        where: { id: 'pay_db_2' },
        data: {
          asaasSplitId: 'spl_old',
          splitStatus: 'DONE',
          splitActualValue: 50,
          splitCancellationReason: null,
          splitSettledAt: expect.any(Date),
        },
      });
    });

    it('handles PAYMENT_SPLIT_CANCELLED logging SystemLog and alerting admin', async () => {
      vi.stubEnv('SUPER_ADMIN_EMAIL', 'admin@syncflow.com');
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_cancel',
        tenantId: 'ten_1',
        asaasSplitId: null,
        registration: { event: { title: 'Trail 21K' } },
      } as any);

      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_CANCELLED',
          payload: {
            payment: {
              id: 'pay_asaas_cancel',
              split: [
                {
                  id: 'spl_cancel',
                  cancellationReason: 'CUSTOMER_DOCUMENTS_PENDING',
                },
              ],
            },
          },
        }),
      );

      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay_cancel' },
        data: expect.objectContaining({
          asaasSplitId: 'spl_cancel',
          splitStatus: 'CANCELLED',
          splitCancellationReason: 'CUSTOMER_DOCUMENTS_PENDING',
        }),
      });
      expect(prisma.systemLog.create).toHaveBeenCalled();
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-email',
        expect.objectContaining({
          to: 'admin@syncflow.com',
          templateId: 'ADMIN_SPLIT_ALERT',
        }),
      );

      // Without SUPER_ADMIN_EMAIL and without cancellationReason
      vi.stubEnv('SUPER_ADMIN_EMAIL', '');
      vi.mocked(mockEmailQueue.add).mockClear();
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_cancel_2',
        tenantId: 'ten_1',
        asaasSplitId: null,
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_CANCELLED',
          payload: { payment: { id: 'pay_asaas_cancel_2' } },
        }),
      );
      expect(mockEmailQueue.add).not.toHaveBeenCalled();
    });

    it('handles PAYMENT_SPLIT_DIVERGENCE_BLOCK and PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED', async () => {
      vi.stubEnv('SUPER_ADMIN_EMAIL', 'admin@syncflow.com');
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_div',
        tenantId: 'ten_1',
        asaasSplitId: 'spl_div',
        registration: null,
      } as any);

      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK',
          payload: { payment: { id: 'pay_asaas_div' } },
        }),
      );

      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay_div' },
        data: expect.objectContaining({
          splitStatus: 'BLOCKED_BY_VALUE_DIVERGENCE',
          splitBlockedAt: expect.any(Date),
          splitCancellationReason: 'VALUE_DIVERGENCE_BLOCK',
        }),
      });
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-email',
        expect.objectContaining({
          templateId: 'ADMIN_SPLIT_ALERT',
        }),
      );

      // Without admin email on divergence block
      vi.stubEnv('SUPER_ADMIN_EMAIL', '');
      vi.mocked(mockEmailQueue.add).mockClear();
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_div_no_email',
        tenantId: 'ten_1',
        asaasSplitId: null,
        registration: { event: { title: 'Maratona 21K' } },
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK',
          payload: { payment: { id: 'pay_asaas_div_2' } },
        }),
      );
      expect(mockEmailQueue.add).not.toHaveBeenCalled();

      // Finished -> DONE
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_div',
        tenantId: 'ten_1',
        asaasSplitId: 'spl_div',
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED',
          payload: {
            payment: {
              id: 'pay_asaas_div',
              split: [{ id: 'spl_div', status: 'DONE' }],
            },
          },
        }),
      );
      expect(prisma.payment.update).toHaveBeenLastCalledWith({
        where: { id: 'pay_div' },
        data: expect.objectContaining({
          splitStatus: 'DONE',
          splitSettledAt: expect.any(Date),
        }),
      });

      // Finished -> fallback CANCELLED with cancellationReason
      vi.mocked(prisma.payment.findUnique).mockResolvedValueOnce({
        id: 'pay_div',
        tenantId: 'ten_1',
        asaasSplitId: 'spl_div',
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED',
          payload: {
            payment: {
              id: 'pay_asaas_div',
              split: [
                { id: 'spl_div', cancellationReason: 'VALUE_DIVERGENCE_BLOCK' },
              ],
            },
          },
        }),
      );
      expect(prisma.payment.update).toHaveBeenLastCalledWith({
        where: { id: 'pay_div' },
        data: expect.objectContaining({
          splitStatus: 'CANCELLED',
          splitCancellationReason: 'VALUE_DIVERGENCE_BLOCK',
        }),
      });
    });
  });

  describe('ACCOUNT_STATUS_* webhooks', () => {
    it('ignores ACCOUNT_STATUS events when account.id is missing or tenant not found', async () => {
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED',
          payload: {},
          webhookEventId: 'wevt_acc_1',
        }),
      );
      expect(prisma.tenant.update).not.toHaveBeenCalled();

      vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce(null);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED',
          payload: { account: { id: 'acc_unknown' } },
          webhookEventId: 'wevt_acc_2',
        }),
      );
      expect(prisma.tenant.update).not.toHaveBeenCalled();
    });

    it('updates Tenant statuses and sends organizer emails for APPROVED, REJECTED, EXPIRING_SOON, EXPIRED, and COMMERCIAL_INFO_APPROVED', async () => {
      const mockTenant = {
        id: 'ten_org_1',
        name: 'Assessoria Run',
        users: [
          { email: 'org@run.com', name: 'Carlos' },
          { email: 'org2@run.com', name: null },
        ],
      };

      // 1. APPROVED
      vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce(mockTenant as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED',
          webhookEventId: 'wevt_acc_ok',
          payload: {
            account: { id: 'acc_1' },
            accountStatus: {
              commercialInfo: 'APPROVED',
              bankAccountInfo: 'APPROVED',
              documentation: 'APPROVED',
              general: 'APPROVED',
            },
          },
        }),
      );
      expect(prisma.tenant.update).toHaveBeenCalledWith({
        where: { id: 'ten_org_1' },
        data: {
          asaasCommercialInfoStatus: 'APPROVED',
          asaasBankAccountStatus: 'APPROVED',
          asaasDocumentationStatus: 'APPROVED',
          asaasAccountStatus: 'APPROVED',
        },
      });
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-email',
        expect.objectContaining({
          to: 'org@run.com',
          templateId: 'SUBACCOUNT_APPROVED',
        }),
      );

      // 2. REJECTED
      vi.mocked(mockEmailQueue.add).mockClear();
      vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce(mockTenant as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_GENERAL_APPROVAL_REJECTED',
          payload: {
            account: { id: 'acc_1' },
            accountStatus: { general: 'REJECTED' },
          },
        }),
      );
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-email',
        expect.objectContaining({
          templateId: 'SUBACCOUNT_REJECTED',
        }),
      );

      // 3. COMMERCIAL_INFO_EXPIRING_SOON
      vi.mocked(mockEmailQueue.add).mockClear();
      vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce(mockTenant as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRING_SOON',
          payload: { account: { id: 'acc_1' } },
        }),
      );
      expect(prisma.tenant.update).toHaveBeenLastCalledWith({
        where: { id: 'ten_org_1' },
        data: { asaasCommercialInfoExpiring: true },
      });
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-email',
        expect.objectContaining({
          templateId: 'SUBACCOUNT_COMMERCIAL_INFO_EXPIRING',
          variables: expect.objectContaining({
            statusLabel: 'PRÓXIMA DO VENCIMENTO',
          }),
        }),
      );

      // 4. COMMERCIAL_INFO_EXPIRED
      vi.mocked(mockEmailQueue.add).mockClear();
      vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce({
        id: 'ten_org_1',
        name: 'Assessoria Run',
        users: [{ email: 'org@run.com', name: null }],
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRED',
          payload: { account: { id: 'acc_1' } },
        }),
      );
      expect(prisma.tenant.update).toHaveBeenLastCalledWith({
        where: { id: 'ten_org_1' },
        data: { asaasCommercialInfoExpired: true },
      });
      expect(mockEmailQueue.add).toHaveBeenCalledWith(
        'send-email',
        expect.objectContaining({
          variables: expect.objectContaining({ statusLabel: 'EXPIRADA' }),
        }),
      );

      // 5. COMMERCIAL_INFO_APPROVED (resets flags, no email)
      vi.mocked(mockEmailQueue.add).mockClear();
      vi.mocked(prisma.tenant.findUnique).mockResolvedValueOnce({
        id: 'ten_org_1',
        name: 'Assessoria Run',
        users: null,
      } as any);
      await processWebhook(
        createMockJob({
          provider: 'asaas',
          event: 'ACCOUNT_STATUS_COMMERCIAL_INFO_APPROVED',
          payload: {
            account: { id: 'acc_1' },
            accountStatus: { commercialInfo: 'APPROVED' },
          },
        }),
      );
      expect(prisma.tenant.update).toHaveBeenLastCalledWith({
        where: { id: 'ten_org_1' },
        data: {
          asaasCommercialInfoStatus: 'APPROVED',
          asaasCommercialInfoExpiring: false,
          asaasCommercialInfoExpired: false,
        },
      });
      expect(mockEmailQueue.add).not.toHaveBeenCalled();
    });
  });
});
