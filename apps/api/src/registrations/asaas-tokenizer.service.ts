import {
  Injectable,
  BadGatewayException,
  InternalServerErrorException,
} from '@nestjs/common';

export interface TokenizeCardParams {
  customerName: string;
  customerEmail: string;
  customerCpf: string;
  remoteIp?: string;
  cardDetails: {
    holderName: string;
    number: string;
    expiryMonth: string;
    expiryYear: string;
    ccv: string;
    holderCpf?: string;
    holderZipCode?: string;
  };
  phone?: string;
}

export interface TokenizedCardResult {
  asaasCustomerId: string;
  creditCardToken: string;
  creditCardBrand: string | null;
  creditCardLast4: string | null;
}

@Injectable()
export class AsaasTokenizerService {
  private getBaseUrl(): string {
    return process.env.ASAAS_ENVIRONMENT === 'production'
      ? 'https://api.asaas.com/v3'
      : 'https://api-sandbox.asaas.com/v3';
  }

  private static readonly USER_AGENT = 'NossaInscricao-SyncFlow/1.0';

  private getHeaders(): Record<string, string> {
    let key = (process.env.ASAAS_API_KEY || '').trim();
    if (
      (key.startsWith('"') && key.endsWith('"')) ||
      (key.startsWith("'") && key.endsWith("'"))
    ) {
      key = key.slice(1, -1).trim();
    }
    if (key.startsWith('$$')) {
      key = key.slice(1);
    }
    if (!key) {
      throw new InternalServerErrorException(
        'Gateway de pagamento não configurado no servidor.',
      );
    }
    return {
      'Content-Type': 'application/json',
      'User-Agent': AsaasTokenizerService.USER_AGENT,
      access_token: key,
    };
  }

  private async findOrCreateCustomer(
    name: string,
    email: string,
    cpfCnpj: string,
    headers: Record<string, string>,
    baseUrl: string,
  ): Promise<string> {
    const cleanCpf = cpfCnpj.replace(/\D/g, '');
    if (cleanCpf) {
      const searchRes = await fetch(
        `${baseUrl}/customers?cpfCnpj=${cleanCpf}`,
        {
          method: 'GET',
          headers,
        },
      );
      if (searchRes.ok) {
        const searchData = (await searchRes.json()) as {
          data?: Array<{ id: string }>;
        };
        if (searchData.data && searchData.data.length > 0) {
          return searchData.data[0].id;
        }
      }
    }

    const createRes = await fetch(`${baseUrl}/customers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name,
        email,
        cpfCnpj: cleanCpf,
      }),
    });

    if (!createRes.ok) {
      throw new BadGatewayException(
        'Não foi possível validar o cadastro do pagador no gateway.',
      );
    }

    const created = (await createRes.json()) as { id: string };
    return created.id;
  }

  /**
   * Tokeniza o cartão de crédito diretamente em memória via Asaas (/v3/creditCard/tokenizeCreditCard).
   * Nenhum dado sensível (PAN ou CVV) é logado ou persistido em banco de dados ou fila Redis.
   */
  async tokenizeCardInMemory(
    params: TokenizeCardParams,
  ): Promise<TokenizedCardResult> {
    const baseUrl = this.getBaseUrl();
    const headers = this.getHeaders();
    const cleanCardNumber = params.cardDetails.number.replace(/\D/g, '');
    const fallbackLast4 = cleanCardNumber.slice(-4) || null;

    const asaasCustomerId = await this.findOrCreateCustomer(
      params.customerName,
      params.customerEmail,
      params.cardDetails.holderCpf || params.customerCpf,
      headers,
      baseUrl,
    );

    const tokenizeRes = await fetch(
      `${baseUrl}/creditCard/tokenizeCreditCard`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          customer: asaasCustomerId,
          creditCard: {
            holderName: params.cardDetails.holderName,
            number: cleanCardNumber,
            expiryMonth: params.cardDetails.expiryMonth,
            expiryYear: params.cardDetails.expiryYear,
            ccv: params.cardDetails.ccv.replace(/\D/g, ''),
          },
          creditCardHolderInfo: {
            name: params.cardDetails.holderName,
            email: params.customerEmail,
            cpfCnpj: (
              params.cardDetails.holderCpf ||
              params.customerCpf ||
              ''
            ).replace(/\D/g, ''),
            postalCode: (params.cardDetails.holderZipCode || '').replace(
              /\D/g,
              '',
            ),
            phone: (params.phone || '21999999999').replace(/\D/g, ''),
            addressNumber: 'S/N',
          },
          remoteIp: params.remoteIp || '127.0.0.1',
        }),
      },
    );

    if (!tokenizeRes.ok) {
      throw new BadGatewayException(
        'Cartão recusado ou inválido na validação com a operadora.',
      );
    }

    const tokenData = (await tokenizeRes.json()) as {
      creditCardToken: string;
      creditCardBrand?: string;
      creditCardNumber?: string;
    };

    return {
      asaasCustomerId,
      creditCardToken: tokenData.creditCardToken,
      creditCardBrand: tokenData.creditCardBrand || null,
      creditCardLast4: tokenData.creditCardNumber || fallbackLast4,
    };
  }
}
