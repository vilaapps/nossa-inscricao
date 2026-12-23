import {
  ASAAS_SUBACCOUNT_WEBHOOK_EVENTS,
  type NormalizedSubaccountPayload,
} from '@syncflow/shared';

export interface AsaasSubaccountResult {
  id: string;
  walletId: string;
  email: string;
  cpfCnpj: string;
  personType?: string;
  companyType?: string | null;
  accountNumber?: {
    agency?: string;
    account?: string;
    accountDigit?: string;
  } | null;
  commercialInfoExpiration?: {
    isExpired?: boolean;
    scheduledDate?: string | null;
  } | null;
  webhookRegistered: boolean;
}

export interface AsaasSplitUpdateItem {
  walletId: string;
  percentualValue?: number;
  fixedValue?: number;
  externalReference?: string;
  description?: string;
}

const ASAAS_USER_AGENT = 'NossaInscricao-SyncFlow/1.0';

function getAsaasBaseUrl(): string {
  return process.env.ASAAS_ENVIRONMENT === 'production'
    ? 'https://api.asaas.com/v3'
    : 'https://api-sandbox.asaas.com/v3';
}

function normalizeAsaasApiKey(raw?: string): string {
  let key = (raw || '').trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  if (key.startsWith('$$')) {
    key = key.slice(1);
  }
  return key;
}

function getAsaasHeaders(): Record<string, string> {
  const key = normalizeAsaasApiKey(process.env.ASAAS_API_KEY);
  if (!key) {
    throw new Error('ASAAS_API_KEY não configurada no servidor.');
  }
  return {
    'Content-Type': 'application/json',
    'User-Agent': ASAAS_USER_AGENT,
    access_token: key,
  };
}

function parseAsaasError(rawText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
      return parsed.errors
        .map((e: any) => e?.description || e?.code)
        .filter(Boolean)
        .join(' | ');
    }
  } catch {
    const sanitized = rawText
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (sanitized.length > 0 && sanitized.length <= 200) {
      return `${fallback} (${sanitized})`;
    }
  }
  return fallback;
}

function buildSubaccountWebhooksConfig(): {
  webhooks?: Array<Record<string, unknown>>;
  webhookRegistered: boolean;
} {
  const isProd = process.env.ASAAS_ENVIRONMENT === 'production';
  const rawApiUrl = (
    process.env.API_PUBLIC_URL ||
    process.env.API_URL ||
    ''
  ).trim();
  const webhookToken = (process.env.ASAAS_WEBHOOK_TOKEN || '').trim();
  const alertEmail = (
    process.env.ASAAS_WEBHOOK_ALERT_EMAIL ||
    process.env.SUPER_ADMIN_EMAIL ||
    ''
  ).trim();

  const isHttpsUrl = /^https:\/\/.+/i.test(rawApiUrl);
  const hasValidToken = webhookToken.length >= 32;
  const hasAlertEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail);

  if (isHttpsUrl && hasValidToken && hasAlertEmail) {
    const cleanBase = rawApiUrl.replace(/\/+$/, '');
    const webhookUrl = cleanBase.endsWith('/api')
      ? `${cleanBase}/webhooks/asaas`
      : `${cleanBase}/api/webhooks/asaas`;
    return {
      webhookRegistered: true,
      webhooks: [
        {
          name: 'SyncFlow Account Status',
          url: webhookUrl,
          email: alertEmail,
          sendType: 'SEQUENTIALLY',
          interrupted: false,
          enabled: true,
          apiVersion: 3,
          authToken: webhookToken,
          events: [...ASAAS_SUBACCOUNT_WEBHOOK_EVENTS],
        },
      ],
    };
  }

  if (isProd) {
    throw new Error(
      'Configuração obrigatória de webhooks ausente para produção: verifique API_PUBLIC_URL (HTTPS), ASAAS_WEBHOOK_TOKEN (32+ caracteres) e ASAAS_WEBHOOK_ALERT_EMAIL.',
    );
  }

  return { webhookRegistered: false };
}

/**
 * Cria uma subconta Não-BaaS na API v3 do Asaas (POST /v3/accounts).
 * Jamais persiste, retorna ou registra em log o `accessToken.apiKey` retornado.
 */
export async function createAsaasSubaccount(
  input: NormalizedSubaccountPayload,
): Promise<AsaasSubaccountResult> {
  const baseUrl = getAsaasBaseUrl();
  const headers = getAsaasHeaders();
  const { webhooks, webhookRegistered } = buildSubaccountWebhooksConfig();

  const body: Record<string, unknown> = {
    name: input.name,
    email: input.email,
    cpfCnpj: input.cpfCnpj,
    mobilePhone: input.mobilePhone,
    incomeValue: input.incomeValue,
    address: input.address,
    addressNumber: input.addressNumber,
    province: input.province,
    postalCode: input.postalCode,
    ...(input.birthDate ? { birthDate: input.birthDate } : {}),
    ...(input.companyType ? { companyType: input.companyType } : {}),
    ...(input.taxRegime ? { taxRegime: input.taxRegime } : {}),
    ...(input.phone ? { phone: input.phone } : {}),
    ...(input.complement ? { complement: input.complement } : {}),
    ...(input.site ? { site: input.site } : {}),
    ...(webhooks ? { webhooks } : {}),
  };

  const response = await fetch(`${baseUrl}/accounts`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const rawError = await response.text();
    const detail = parseAsaasError(
      rawError,
      `Erro Asaas (${response.status}): não foi possível criar a subconta.`,
    );
    throw new Error(detail);
  }

  const data = (await response.json()) as Record<string, any>;
  if (!data?.id || !data?.walletId) {
    throw new Error(
      'Resposta inesperada do Asaas ao criar subconta (id ou walletId ausente).',
    );
  }

  return {
    id: String(data.id),
    walletId: String(data.walletId),
    email: String(data.email || input.email),
    cpfCnpj: String(data.cpfCnpj || input.cpfCnpj),
    personType: data.personType,
    companyType: data.companyType ?? null,
    accountNumber: data.accountNumber ?? null,
    commercialInfoExpiration: data.commercialInfoExpiration ?? null,
    webhookRegistered,
  };
}

/**
 * Consulta os dados cadastrais de uma subconta pela conta-pai (GET /v3/accounts/{id}).
 */
export async function getAsaasSubaccount(
  accountId: string,
): Promise<AsaasSubaccountResult> {
  const baseUrl = getAsaasBaseUrl();
  const headers = getAsaasHeaders();

  const response = await fetch(
    `${baseUrl}/accounts/${encodeURIComponent(accountId)}`,
    {
      method: 'GET',
      headers,
    },
  );

  if (!response.ok) {
    const rawError = await response.text();
    throw new Error(
      parseAsaasError(
        rawError,
        `Não foi possível consultar a subconta Asaas (${response.status}).`,
      ),
    );
  }

  const data = (await response.json()) as Record<string, any>;
  return {
    id: String(data.id),
    walletId: String(data.walletId),
    email: String(data.email || ''),
    cpfCnpj: String(data.cpfCnpj || ''),
    personType: data.personType,
    companyType: data.companyType ?? null,
    accountNumber: data.accountNumber ?? null,
    commercialInfoExpiration: data.commercialInfoExpiration ?? null,
    webhookRegistered: true,
  };
}

/**
 * Reenvia o link de ativação para uma subconta Não-BaaS (POST /v3/accounts/{id}/resendActivationLink).
 * O Asaas permite no máximo 1 reenvio por subconta.
 */
export async function resendAsaasActivationLink(
  accountId: string,
): Promise<void> {
  const baseUrl = getAsaasBaseUrl();
  const headers = getAsaasHeaders();

  const response = await fetch(
    `${baseUrl}/accounts/${encodeURIComponent(accountId)}/resendActivationLink`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    },
  );

  if (!response.ok) {
    const rawError = await response.text();
    throw new Error(
      parseAsaasError(
        rawError,
        `Não foi possível reenviar o link de ativação (${response.status}).`,
      ),
    );
  }
}

/**
 * Atualiza a configuração de Split de uma cobrança existente (PUT /v3/payments/{id}).
 * Nunca envia `split: []` ou `null` para evitar desativação acidental no Asaas.
 */
export async function updateAsaasPaymentSplit(
  paymentId: string,
  split: AsaasSplitUpdateItem[],
): Promise<Record<string, any>> {
  if (!Array.isArray(split) || split.length === 0) {
    throw new Error('É obrigatório informar ao menos um destinatário no Split.');
  }

  const baseUrl = getAsaasBaseUrl();
  const headers = getAsaasHeaders();

  const response = await fetch(
    `${baseUrl}/payments/${encodeURIComponent(paymentId)}`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({ split }),
    },
  );

  if (!response.ok) {
    const rawError = await response.text();
    throw new Error(
      parseAsaasError(
        rawError,
        `Não foi possível atualizar o Split da cobrança (${response.status}).`,
      ),
    );
  }

  return (await response.json()) as Record<string, any>;
}
