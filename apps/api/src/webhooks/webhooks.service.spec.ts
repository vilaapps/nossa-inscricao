import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException, BadRequestException } from '@nestjs/common';
import { WebhooksService } from './webhooks.service';
import { getQueueToken } from '@nestjs/bullmq';
import { QueueName } from '@syncflow/shared';
import { PrismaService } from '../infrastructure/prisma/prisma.service';

describe('WebhooksService', () => {
  let service: WebhooksService;
  let mockQueue: { add: jest.Mock };
  let mockPrisma: {
    webhookEvent: {
      create: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
    };
  };
  const originalEnv = process.env;

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      ASAAS_WEBHOOK_TOKEN: 'whsec_expected_secret_32_characters_ok',
    };

    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-id' }),
    };

    mockPrisma = {
      webhookEvent: {
        create: jest.fn().mockResolvedValue({ id: 'wevt_1' }),
        findUnique: jest.fn(),
        update: jest
          .fn()
          .mockResolvedValue({ id: 'wevt_1', status: 'PENDING' }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebhooksService,
        { provide: getQueueToken(QueueName.WEBHOOK), useValue: mockQueue },
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<WebhooksService>(WebhooksService);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('handleAsaasWebhook', () => {
    const validBody = {
      id: 'evt_asaas_001',
      event: 'PAYMENT_RECEIVED',
      account: { id: 'acc_sub_123' },
      payment: { id: 'pay_asaas_123' },
    };

    it('should validate token via timingSafeEqual, persist WebhookEvent, and enqueue job', async () => {
      const result = await service.handleAsaasWebhook(
        validBody,
        'whsec_expected_secret_32_characters_ok',
      );

      expect(mockPrisma.webhookEvent.create).toHaveBeenCalledWith({
        data: {
          provider: 'asaas',
          externalEventId: 'evt_asaas_001',
          eventType: 'PAYMENT_RECEIVED',
          asaasAccountId: 'acc_sub_123',
          status: 'PENDING',
          payload: validBody,
        },
      });
      expect(mockQueue.add).toHaveBeenCalledWith(
        'process-webhook',
        expect.objectContaining({
          provider: 'asaas',
          event: 'PAYMENT_RECEIVED',
          payload: validBody,
          signature: 'verified',
          receivedAt: expect.any(String),
          webhookEventId: 'wevt_1',
          externalEventId: 'evt_asaas_001',
        }),
        expect.any(Object),
      );
      expect(result).toEqual({ success: true });
    });

    it('should hash payload deterministically when body.id is absent and handle missing account', async () => {
      const bodyWithoutId = {
        event: 'PAYMENT_SPLIT_DONE',
        payment: { id: 'pay_2' },
      };

      const result = await service.handleAsaasWebhook(
        bodyWithoutId,
        'whsec_expected_secret_32_characters_ok',
      );

      expect(mockPrisma.webhookEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          externalEventId: expect.stringMatching(/^evt_hash_[a-f0-9]{64}$/),
          asaasAccountId: null,
        }),
      });
      expect(result).toEqual({ success: true });
    });

    it('should short-circuit duplicate webhook events with HTTP 200 without re-enqueuing', async () => {
      mockPrisma.webhookEvent.create.mockRejectedValueOnce({ code: 'P2002' });
      mockPrisma.webhookEvent.findUnique.mockResolvedValueOnce({
        id: 'wevt_existing',
        status: 'DONE',
      });

      const result = await service.handleAsaasWebhook(
        validBody,
        'whsec_expected_secret_32_characters_ok',
      );

      expect(result).toEqual({ success: true, duplicate: true });
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it('should re-enqueue previously FAILED webhook events on redelivery', async () => {
      mockPrisma.webhookEvent.create.mockRejectedValueOnce({ code: 'P2002' });
      mockPrisma.webhookEvent.findUnique.mockResolvedValueOnce({
        id: 'wevt_failed',
        status: 'FAILED',
      });

      const result = await service.handleAsaasWebhook(
        validBody,
        'whsec_expected_secret_32_characters_ok',
      );

      expect(mockPrisma.webhookEvent.update).toHaveBeenCalledWith({
        where: { id: 'wevt_failed' },
        data: { status: 'PENDING', errorMessage: null },
      });
      expect(mockQueue.add).toHaveBeenCalledWith(
        'process-webhook',
        expect.objectContaining({ webhookEventId: 'wevt_failed' }),
        expect.any(Object),
      );
      expect(result).toEqual({ success: true });
    });

    it('should rethrow non-P2002 database errors', async () => {
      mockPrisma.webhookEvent.create.mockRejectedValueOnce(
        new Error('DB offline'),
      );

      await expect(
        service.handleAsaasWebhook(
          validBody,
          'whsec_expected_secret_32_characters_ok',
        ),
      ).rejects.toThrow('DB offline');
    });

    it('should reject webhook with 401 when ASAAS_WEBHOOK_TOKEN is not configured (fail-closed)', async () => {
      delete process.env.ASAAS_WEBHOOK_TOKEN;

      await expect(
        service.handleAsaasWebhook(
          validBody,
          'whsec_expected_secret_32_characters_ok',
        ),
      ).rejects.toThrow(
        new UnauthorizedException(
          'Asaas webhook authentication token is not configured',
        ),
      );
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it('should reject webhook with 401 when token is missing or invalid', async () => {
      await expect(service.handleAsaasWebhook(validBody, '')).rejects.toThrow(
        new UnauthorizedException('Invalid Asaas webhook token'),
      );
      await expect(
        service.handleAsaasWebhook(validBody, 'short'),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid Asaas webhook token'),
      );
      await expect(
        service.handleAsaasWebhook(
          validBody,
          'whsec_expected_secret_32_characters_oX',
        ),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid Asaas webhook token'),
      );
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it('should reject malformed webhook payload missing event name', async () => {
      await expect(
        service.handleAsaasWebhook(
          {},
          'whsec_expected_secret_32_characters_ok',
        ),
      ).rejects.toThrow(
        new BadRequestException('Invalid webhook payload: missing event'),
      );
      expect(mockQueue.add).not.toHaveBeenCalled();
    });
  });
});
