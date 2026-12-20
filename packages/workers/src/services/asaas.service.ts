export interface AsaasCustomerInput {
  name: string;
  cpfCnpj: string;
  email?: string;
}

export interface AsaasPaymentInput {
  customerId: string;
  billingType: 'PIX' | 'CREDIT_CARD';
  value: number;
  dueDate: string;
  externalReference?: string;
  creditCardToken?: string;
  creditCard?: {
    holderName: string;
    number: string;
    expiryMonth: string;
    expiryYear: string;
    ccv: string;
  };
  creditCardHolderInfo?: {
    name: string;
    email: string;
    cpfCnpj: string;
    postalCode: string;
    phone: string;
    addressNumber?: string;
  };
}

export class AsaasService {
  private readonly baseUrl: string;
  private readonly globalApiKey: string;

  constructor(
    apiKey?: string,
    isProduction: boolean = process.env.ASAAS_ENVIRONMENT === 'production',
  ) {
    this.baseUrl = isProduction
      ? 'https://api.asaas.com/v3'
      : 'https://api-sandbox.asaas.com/v3';

    let key = apiKey ?? process.env.ASAAS_API_KEY ?? '';
    if (key.startsWith('$$')) {
      key = key.slice(1);
    }
    this.globalApiKey = key;
  }

  private getHeaders(customApiKey?: string): Record<string, string> {
    const key = customApiKey || this.globalApiKey;
    if (!key) {
      throw new Error('Asaas API key is missing');
    }
    return {
      'Content-Type': 'application/json',
      access_token: key,
    };
  }

  // Busca um cliente existente no Asaas pelo CPF/CNPJ ou Email
  async findCustomer(
    cpfCnpj: string,
    email?: string,
    customApiKey?: string,
  ): Promise<string | null> {
    const cleanCpfCnpj = cpfCnpj ? cpfCnpj.replace(/\D/g, '') : '';
    let url = `${this.baseUrl}/customers`;

    if (cleanCpfCnpj) {
      url += `?cpfCnpj=${cleanCpfCnpj}`;
    } else if (email) {
      url += `?email=${encodeURIComponent(email)}`;
    } else {
      return null;
    }

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: this.getHeaders(customApiKey),
      });

      if (!response.ok) {
        return null;
      }

      const data: any = await response.json();
      if (data && data.data && data.data.length > 0) {
        return data.data[0].id;
      }
    } catch {
      // Ignora falhas na busca e deixa seguir para criação de um novo
    }

    return null;
  }

  // Cria um cliente no gateway do Asaas
  async createCustomer(
    input: AsaasCustomerInput,
    customApiKey?: string,
  ): Promise<string> {
    const response = await fetch(`${this.baseUrl}/customers`, {
      method: 'POST',
      headers: this.getHeaders(customApiKey),
      body: JSON.stringify({
        name: input.name,
        cpfCnpj: input.cpfCnpj,
        email: input.email,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Failed to create Asaas customer: ${response.statusText} - ${errorText}`,
      );
    }

    const data: any = await response.json();
    return data.id;
  }

  // Busca uma cobrança existente pelo externalReference (idempotência em retries)
  async findPaymentByExternalReference(
    externalReference: string,
    customApiKey?: string,
  ): Promise<any | null> {
    const ref = externalReference?.trim();
    if (!ref) {
      return null;
    }

    try {
      const response = await fetch(
        `${this.baseUrl}/payments?externalReference=${encodeURIComponent(ref)}`,
        {
          method: 'GET',
          headers: this.getHeaders(customApiKey),
        },
      );

      if (!response.ok) {
        return null;
      }

      const data: any = await response.json();
      if (data && Array.isArray(data.data) && data.data.length > 0) {
        return data.data[0];
      }
    } catch {
      // Falha na consulta de idempotência deixa seguir o fluxo normal
    }

    return null;
  }

  // Cria uma cobrança (PIX ou Cartão de Crédito via Token PCI-DSS)
  async createPayment(
    input: AsaasPaymentInput,
    customApiKey?: string,
  ): Promise<any> {
    const body: any = {
      customer: input.customerId,
      billingType: input.billingType,
      value: input.value,
      dueDate: input.dueDate,
      externalReference: input.externalReference,
    };

    if (input.billingType === 'CREDIT_CARD') {
      if (input.creditCardToken) {
        body.creditCardToken = input.creditCardToken;
      } else if (input.creditCard && input.creditCardHolderInfo) {
        body.creditCard = input.creditCard;
        body.creditCardHolderInfo = input.creditCardHolderInfo;
      } else {
        throw new Error(
          'Credit card token or details are required for CREDIT_CARD billing type',
        );
      }
    }

    const response = await fetch(`${this.baseUrl}/payments`, {
      method: 'POST',
      headers: this.getHeaders(customApiKey),
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Failed to create Asaas payment: ${response.statusText} - ${errorText}`,
      );
    }

    return response.json();
  }

  // Retorna os dados de copia-e-cola e expiração do PIX
  async getPixQrCode(
    paymentId: string,
    customApiKey?: string,
  ): Promise<{ payload: string; expirationDate: string }> {
    const response = await fetch(
      `${this.baseUrl}/payments/${encodeURIComponent(paymentId)}/pixQrCode`,
      {
        method: 'GET',
        headers: this.getHeaders(customApiKey),
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Failed to retrieve Asaas PIX details: ${response.statusText} - ${errorText}`,
      );
    }

    const data: any = await response.json();
    return {
      payload: data.payload,
      expirationDate: data.expirationDate,
    };
  }

  // Cancela/exclui uma cobrança pendente
  async deletePayment(paymentId: string, customApiKey?: string): Promise<void> {
    const response = await fetch(
      `${this.baseUrl}/payments/${encodeURIComponent(paymentId)}`,
      {
        method: 'DELETE',
        headers: this.getHeaders(customApiKey),
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Failed to delete Asaas payment: ${response.statusText} - ${errorText}`,
      );
    }
  }

  // Estorna um pagamento já efetuado
  async refundPayment(
    paymentId: string,
    value?: number,
    description?: string,
    customApiKey?: string,
  ): Promise<any> {
    const body: any = {};
    if (value) body.value = value;
    if (description) body.description = description;

    const response = await fetch(
      `${this.baseUrl}/payments/${encodeURIComponent(paymentId)}/refund`,
      {
        method: 'POST',
        headers: this.getHeaders(customApiKey),
        body: Object.keys(body).length > 0 ? JSON.stringify(body) : undefined,
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Failed to refund Asaas payment: ${response.statusText} - ${errorText}`,
      );
    }

    return response.json();
  }
}

export const asaasService = new AsaasService();
