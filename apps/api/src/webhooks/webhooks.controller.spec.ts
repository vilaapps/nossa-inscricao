import { Test, TestingModule } from '@nestjs/testing';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';

describe('WebhooksController', () => {
  let controller: WebhooksController;
  let service: WebhooksService;

  const mockWebhooksService = {
    handleAsaasWebhook: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [WebhooksController],
      providers: [{ provide: WebhooksService, useValue: mockWebhooksService }],
    }).compile();

    controller = module.get<WebhooksController>(WebhooksController);
    service = module.get<WebhooksService>(WebhooksService);
  });

  describe('handleAsaas', () => {
    it('should forward request body and asaas-access-token header to the service', async () => {
      const body = { event: 'PAYMENT_RECEIVED', payment: { id: 'pay_1' } };
      const mockResult = { success: true };
      mockWebhooksService.handleAsaasWebhook.mockResolvedValueOnce(mockResult);

      const result = await controller.handleAsaas(body, 'whsec_valid_123');

      expect(service.handleAsaasWebhook).toHaveBeenCalledWith(
        body,
        'whsec_valid_123',
      );
      expect(result).toEqual(mockResult);
    });

    it('should fallback to legacy signature or empty string when asaas-access-token is omitted', async () => {
      const body = { event: 'PAYMENT_RECEIVED', payment: { id: 'pay_1' } };
      mockWebhooksService.handleAsaasWebhook.mockResolvedValue({
        success: true,
      });

      await controller.handleAsaas(body, undefined, 'legacy_tok');
      expect(service.handleAsaasWebhook).toHaveBeenCalledWith(
        body,
        'legacy_tok',
      );

      await controller.handleAsaas(body, undefined, undefined);
      expect(service.handleAsaasWebhook).toHaveBeenCalledWith(body, '');
    });
  });
});
