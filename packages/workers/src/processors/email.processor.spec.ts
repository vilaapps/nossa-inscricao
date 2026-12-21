import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processEmail, buildHtmlTemplate } from './email.processor';
import { ResendService } from '../services/resend.service';
import { Job } from 'bullmq';

// Mock do ResendService
vi.mock('../services/resend.service', () => {
  const mockSendEmail = vi.fn().mockResolvedValue({ id: 'email-id' });
  return {
    ResendService: vi.fn().mockImplementation(() => {
      return {
        sendEmail: mockSendEmail,
      };
    }),
  };
});

describe('Email Processor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createMockJob = (data: any) => {
    return {
      data,
    } as Job;
  };

  // deve enviar email com o template de PIX Pendente
  it('should process and send PAYMENT_PENDING_PIX template email', async () => {
    // Arrange
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Pendente — PIX',
      templateId: 'PAYMENT_PENDING_PIX',
      tenantId: 'ten_1',
      variables: {
        userName: 'Astro Buyer',
        pixQrCode: 'pix-code-123',
        amount: '199.90',
      },
    });

    // Act
    await processEmail(job);

    // Assert
    const resendInstance = vi.mocked(ResendService).mock.results[0].value;
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Inscrição Pendente — PIX',
      expect.stringContaining('pix-code-123')
    );
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Inscrição Pendente — PIX',
      expect.stringContaining('R$ 199.90')
    );
  });

  // deve enviar email com o template de confirmacao de inscricao
  it('should process and send REGISTRATION_CONFIRMED template email', async () => {
    // Arrange
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Confirmada!',
      templateId: 'REGISTRATION_CONFIRMED',
      tenantId: 'ten_1',
      variables: {
        userName: 'Astro Attendee',
        eventName: 'React Conf 2026',
      },
    });

    // Act
    await processEmail(job);

    // Assert
    const resendInstance = vi.mocked(ResendService).mock.results[0].value;
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Inscrição Confirmada!',
      expect.stringContaining('React Conf 2026')
    );
  });

  // deve enviar email com o template de expiracao de inscricao
  it('should process and send REGISTRATION_EXPIRED template email', async () => {
    // Arrange
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Expirada',
      templateId: 'REGISTRATION_EXPIRED',
      tenantId: 'ten_1',
      variables: {
        userName: 'Astro Lazy',
        eventName: 'React Conf 2026',
      },
    });

    // Act
    await processEmail(job);

    // Assert
    const resendInstance = vi.mocked(ResendService).mock.results[0].value;
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Inscrição Expirada',
      expect.stringContaining('Inscrição Expirada')
    );
  });

  // deve enviar email com o template de reembolso de inscricao
  it('should process and send REGISTRATION_REFUNDED template email', async () => {
    // Arrange
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Reembolsada',
      templateId: 'REGISTRATION_REFUNDED',
      tenantId: 'ten_1',
      variables: {
        userName: 'Astro Refunded',
        eventName: 'React Conf 2026',
      },
    });

    // Act
    await processEmail(job);

    // Assert
    const resendInstance = vi.mocked(ResendService).mock.results[0].value;
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Inscrição Reembolsada',
      expect.stringContaining('Inscrição Reembolsada')
    );
  });

  // deve testar fallbacks de variaveis vazias e templates desconhecidos
  it('should apply fallbacks when variables are missing or template is unknown', async () => {
    // Arrange
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Aviso Customizado',
      templateId: 'UNKNOWN_TEMPLATE',
      tenantId: 'ten_1',
      variables: {
        customField: 'Valor customizado',
      },
    });

    // Act
    await processEmail(job);

    // Assert
    const resendInstance = vi.mocked(ResendService).mock.results[0].value;
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Aviso Customizado',
      expect.stringContaining('Participante') // Fallback de userName
    );
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Aviso Customizado',
      expect.stringContaining('customField') // Renderizacao de chave desconhecida
    );
  });

  // deve propagar erro se o servico do Resend falhar
  it('should throw an error if the resend service fails', async () => {
    // Arrange
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Confirmada!',
      templateId: 'REGISTRATION_CONFIRMED',
      tenantId: 'ten_1',
      variables: {
        userName: 'Astro Attendee',
        eventName: 'React Conf 2026',
      },
    });

    // Forçamos falha no resendService
    const mockSendEmail = vi.fn().mockRejectedValue(new Error('Resend API Error'));
    vi.mocked(ResendService).mockImplementationOnce(() => {
      return {
        sendEmail: mockSendEmail,
      } as any;
    });

    // Act & Assert
    await expect(processEmail(job)).rejects.toThrow('Resend API Error');
  });

  // Testes diretos da geracao do HTML para garantir 100% de cobertura nos fallbacks internos dos templates conhecidos
  describe('buildHtmlTemplate fallbacks', () => {
    it('should test buildHtmlTemplate fallbacks for PAYMENT_PENDING_PIX', () => {
      const html = buildHtmlTemplate('PAYMENT_PENDING_PIX', 'Subject', {});
      expect(html).toContain('Participante'); // userName fallback
      expect(html).toContain('R$ 0.00'); // amount fallback
    });

    it('should test buildHtmlTemplate fallbacks for REGISTRATION_CONFIRMED', () => {
      const html = buildHtmlTemplate('REGISTRATION_CONFIRMED', 'Subject', {});
      expect(html).toContain('Participante');
      expect(html).toContain('Evento');
    });

    it('should test buildHtmlTemplate fallbacks for REGISTRATION_EXPIRED', () => {
      const html = buildHtmlTemplate('REGISTRATION_EXPIRED', 'Subject', {});
      expect(html).toContain('Participante');
      expect(html).toContain('Evento');
    });

    it('should test buildHtmlTemplate fallbacks for REGISTRATION_REFUNDED', () => {
      const html = buildHtmlTemplate('REGISTRATION_REFUNDED', 'Subject', {});
      expect(html).toContain('Participante');
      expect(html).toContain('Evento');
    });

    it('should test buildHtmlTemplate for REGISTRATION_BATCH_CLOSED', () => {
      const html = buildHtmlTemplate('REGISTRATION_BATCH_CLOSED', 'Lote Encerrado', {
        userName: 'Carlos',
        eventName: 'Corrida 10K',
      });
      expect(html).toContain('Lote de Inscrição Encerrado');
      expect(html).toContain('Carlos');
      expect(html).toContain('Corrida 10K');
    });

    it('should test buildHtmlTemplate fallbacks for REGISTRATION_BATCH_CLOSED', () => {
      const html = buildHtmlTemplate('REGISTRATION_BATCH_CLOSED', 'Lote Encerrado', {});
      expect(html).toContain('Participante');
      expect(html).toContain('Evento');
    });

    it('should customize message for free event in REGISTRATION_CONFIRMED and escape HTML injection', () => {
      const html = buildHtmlTemplate('REGISTRATION_CONFIRMED', 'Confirmado <script>', {
        userName: 'Maria <a href="https://evil.com">Phish</a>',
        eventName: 'Corrida Gratuita',
        isFree: 'true',
      });
      expect(html).toContain('está oficialmente <strong>CONFIRMADA</strong>!');
      expect(html).not.toContain('Seu pagamento foi confirmado');
      expect(html).toContain('&lt;a href=&quot;https://evil.com&quot;&gt;');
      expect(html).not.toContain('<script>');
    });
    it('should build HTML templates for subaccount and admin split alerts with fallbacks', () => {
      const approved = buildHtmlTemplate('SUBACCOUNT_APPROVED', 'Aprovada', {
        userName: 'Org <script>',
        organizationName: 'Corrida BR',
      });
      expect(approved).toContain('Conta de Recebimento Aprovada!');
      expect(approved).toContain('Corrida BR');
      expect(approved).not.toContain('<script>');
      expect(buildHtmlTemplate('SUBACCOUNT_APPROVED', 'Ok', {})).toContain(
        'Organizador',
      );

      const rejected = buildHtmlTemplate('SUBACCOUNT_REJECTED', 'Reprovada', {
        userName: 'Org',
        organizationName: 'Corrida BR',
      });
      expect(rejected).toContain('Pendência na Conta de Recebimento');
      expect(buildHtmlTemplate('SUBACCOUNT_REJECTED', 'Rej', {})).toContain(
        'sua organização',
      );

      const expiring = buildHtmlTemplate(
        'SUBACCOUNT_COMMERCIAL_INFO_EXPIRING',
        'Expirando',
        {
          userName: 'Org',
          organizationName: 'Corrida BR',
          statusLabel: 'EXPIRADA',
        },
      );
      expect(expiring).toContain('EXPIRADA');
      expect(
        buildHtmlTemplate('SUBACCOUNT_COMMERCIAL_INFO_EXPIRING', 'Exp', {}),
      ).toContain('PRÓXIMA DO VENCIMENTO');

      const splitAlert = buildHtmlTemplate('ADMIN_SPLIT_ALERT', 'Divergência', {
        eventType: 'PAYMENT_SPLIT_DIVERGENCE_BLOCK',
        gatewayPaymentId: 'pay_999',
        eventName: 'Maratona 42K',
        reason: 'VALUE_DIVERGENCE_BLOCK',
      });
      expect(splitAlert).toContain('PAYMENT_SPLIT_DIVERGENCE_BLOCK');
      expect(splitAlert).toContain('pay_999');
      expect(buildHtmlTemplate('ADMIN_SPLIT_ALERT', 'Alert', {})).toContain(
        'PAYMENT_SPLIT_ALERT',
      );
    });
  });

  // Em teste de carga (DEV) o envio é pulado para não estourar a cota do Resend
  it('should skip sending when EMAIL_DISABLED is "true"', async () => {
    // Arrange
    vi.stubEnv('EMAIL_DISABLED', 'true');
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Confirmada!',
      templateId: 'REGISTRATION_CONFIRMED',
      tenantId: 'ten_1',
      variables: { userName: 'Astro', eventName: 'React Conf 2026' },
    });

    // Act
    await processEmail(job);

    // Assert
    expect(vi.mocked(ResendService)).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('should pass attachments to resendService when provided in job data', async () => {
    // Arrange
    const attachments = [{ filename: 'comprovante.pdf', content: 'base64-pdf' }];
    const job = createMockJob({
      to: 'buyer@test.com',
      subject: 'Inscrição Confirmada!',
      templateId: 'REGISTRATION_CONFIRMED',
      tenantId: 'ten_1',
      variables: {
        userName: 'Astro Attendee',
        eventName: 'React Conf 2026',
      },
      attachments,
    });

    // Act
    await processEmail(job);

    // Assert
    const resendInstance = vi.mocked(ResendService).mock.results[0].value;
    expect(resendInstance.sendEmail).toHaveBeenCalledWith(
      'buyer@test.com',
      'Inscrição Confirmada!',
      expect.stringContaining('React Conf 2026'),
      undefined,
      undefined,
      attachments,
    );
  });
});
