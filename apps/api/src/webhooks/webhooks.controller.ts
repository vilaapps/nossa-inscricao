import {
  Controller,
  Post,
  Body,
  Headers,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { WebhooksService } from './webhooks.service';

@ApiTags('Webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Post('asaas')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recebe notificações autenticadas de eventos de cobrança do Asaas',
  })
  @ApiResponse({
    status: 200,
    description: 'Notificação autenticada e enfileirada com sucesso',
  })
  @ApiResponse({
    status: 401,
    description: 'Token de autenticação do webhook ausente ou inválido',
  })
  async handleAsaas(
    @Body() body: Record<string, unknown>,
    @Headers('asaas-access-token') accessToken?: string,
    @Headers('asaas-signature') legacySignature?: string,
  ) {
    return this.webhooksService.handleAsaasWebhook(
      body,
      accessToken || legacySignature || '',
    );
  }
}
