import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException, BadRequestException } from '@nestjs/common';
import { WebhooksService } from './webhooks.service';
import { getQueueToken } from '@nestjs/bullmq';
import { QueueName } from '@syncflow/shared';

describe('WebhooksService', () => {
  let service: WebhooksService;
  let mockQueue: { add: jest.Mock };
  const originalEnv = process.env;

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      ASAAS_WEBHOOK_TOKEN: 'whsec_expected_secret',
    };

    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-id' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebhooksService,
        { provide: getQueueToken(QueueName.WEBHOOK), useValue: mockQueue },
      ],
    }).compile();

    service = module.get<WebhooksService>(WebhooksService);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('handleAsaasWebhook', () => {
    const validBody = {
      event: 'PAYMENT_RECEIVED',
      payment: { id: 'pay_asaas_123' },
    };

    it('should validate token via timingSafeEqual and enqueue webhook job', async () => {
      const result = await service.handleAsaasWebhook(
        validBody,
        'whsec_expected_secret',
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        'process-webhook',
        expect.objectContaining({
          provider: 'asaas',
          event: 'PAYMENT_RECEIVED',
          payload: validBody,
          signature: 'verified',
          receivedAt: expect.any(String),
        }),
        expect.any(Object),
      );
      expect(result).toEqual({ success: true });
    });

    it('should reject webhook with 401 when ASAAS_WEBHOOK_TOKEN is not configured (fail-closed)', async () => {
      delete process.env.ASAAS_WEBHOOK_TOKEN;

      await expect(
        service.handleAsaasWebhook(validBody, 'whsec_expected_secret'),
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
        service.handleAsaasWebhook(validBody, 'whsec_wrong_length_or_val!'),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid Asaas webhook token'),
      );
      await expect(
        service.handleAsaasWebhook(validBody, 'whsec_expected_secreX'),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid Asaas webhook token'),
      );
      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it('should reject malformed webhook payload missing event name', async () => {
      await expect(
        service.handleAsaasWebhook({}, 'whsec_expected_secret'),
      ).rejects.toThrow(
        new BadRequestException('Invalid webhook payload: missing event'),
      );
      expect(mockQueue.add).not.toHaveBeenCalled();
    });
  });
});
