import {
  BadGatewayException,
  InternalServerErrorException,
} from '@nestjs/common';
import { AsaasTokenizerService } from './asaas-tokenizer.service';

describe('AsaasTokenizerService', () => {
  let service: AsaasTokenizerService;
  const originalEnv = process.env;
  const originalFetch = global.fetch;

  const baseParams = {
    customerName: 'Atleta Teste',
    customerEmail: 'atleta@test.com',
    customerCpf: '123.456.789-00',
    remoteIp: '203.0.113.10',
    phone: '21988887777',
    cardDetails: {
      holderName: 'ATLETA TESTE',
      number: '4444 4444 4444 1234',
      expiryMonth: '12',
      expiryYear: '2030',
      ccv: '123',
      holderCpf: '123.456.789-00',
      holderZipCode: '20000-000',
    },
  };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      ASAAS_API_KEY: '$$aact_test_secret',
      ASAAS_ENVIRONMENT: 'sandbox',
    };
    service = new AsaasTokenizerService();
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('should throw InternalServerErrorException when ASAAS_API_KEY is missing', async () => {
    delete process.env.ASAAS_API_KEY;

    await expect(service.tokenizeCardInMemory(baseParams)).rejects.toThrow(
      InternalServerErrorException,
    );
  });

  it('should reuse existing Asaas customer and tokenize card in sandbox', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [{ id: 'cus_existing' }] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          creditCardToken: 'tok_safe_999',
          creditCardBrand: 'VISA',
          creditCardNumber: '1234',
        }),
      });

    const result = await service.tokenizeCardInMemory(baseParams);

    expect(result).toEqual({
      asaasCustomerId: 'cus_existing',
      creditCardToken: 'tok_safe_999',
      creditCardBrand: 'VISA',
      creditCardLast4: '1234',
    });
    expect(global.fetch).toHaveBeenNthCalledWith(
      1,
      'https://api-sandbox.asaas.com/v3/customers?cpfCnpj=12345678900',
      expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': 'NossaInscricao-SyncFlow/1.0',
          access_token: '$aact_test_secret',
        }),
      }),
    );
  });

  it('should create customer in production URL when not found and fallback last4/brand', async () => {
    process.env.ASAAS_ENVIRONMENT = 'production';
    process.env.ASAAS_API_KEY = '"$aact_prod_secret"';

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 'cus_created_prod' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          creditCardToken: 'tok_prod_111',
        }),
      });

    const result = await service.tokenizeCardInMemory({
      ...baseParams,
      remoteIp: undefined,
      phone: undefined,
      cardDetails: {
        ...baseParams.cardDetails,
        holderCpf: undefined,
        holderZipCode: undefined,
      },
    });

    expect(result).toEqual({
      asaasCustomerId: 'cus_created_prod',
      creditCardToken: 'tok_prod_111',
      creditCardBrand: null,
      creditCardLast4: '1234',
    });
    expect(global.fetch).toHaveBeenNthCalledWith(
      3,
      'https://api.asaas.com/v3/creditCard/tokenizeCreditCard',
      expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': 'NossaInscricao-SyncFlow/1.0',
          access_token: '$aact_prod_secret',
        }),
      }),
    );
  });

  it('should skip customer search when CPF is empty and throw BadGatewayException on customer or tokenize failure', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({ ok: false });

    await expect(
      service.tokenizeCardInMemory({
        ...baseParams,
        customerCpf: '',
        cardDetails: { ...baseParams.cardDetails, holderCpf: '' },
      }),
    ).rejects.toThrow(BadGatewayException);

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 'cus_1' }),
      })
      .mockResolvedValueOnce({ ok: false });

    await expect(
      service.tokenizeCardInMemory({
        ...baseParams,
        cardDetails: { ...baseParams.cardDetails, number: '' },
      }),
    ).rejects.toThrow(BadGatewayException);
  });
});
