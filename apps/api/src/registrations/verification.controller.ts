import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ReceiptService, PublicReceiptVerification } from './receipt.service';
import { RateLimit } from '../infrastructure/security/rate-limit.guard';

@ApiTags('Verificação')
@Controller('verificar')
export class VerificationController {
  constructor(private readonly receiptService: ReceiptService) {}

  @Get(':code')
  @RateLimit(20, 60_000)
  @ApiOperation({
    summary: 'Consulta pública da autenticidade de um comprovante de inscrição',
  })
  @ApiResponse({
    status: 200,
    description: 'Dados públicos de verificação retornados',
  })
  @ApiResponse({ status: 404, description: 'Comprovante não encontrado' })
  async verify(
    @Param('code') code: string,
  ): Promise<PublicReceiptVerification> {
    return this.receiptService.verifyReceipt(code);
  }
}
