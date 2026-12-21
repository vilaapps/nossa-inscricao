import { PaymentSplitInstruction } from '../types';

export const PLATFORM_TENANT_ID = 'tenant-platform';

export const ASAAS_ACCOUNT_MODES = [
  'NONE',
  'SUBACCOUNT',
  'EXTERNAL_WALLET',
] as const;

export const ASAAS_ACCOUNT_STATUSES = [
  'NOT_CONFIGURED',
  'PENDING',
  'AWAITING_APPROVAL',
  'APPROVED',
  'REJECTED',
] as const;

export const ASAAS_COMPANY_TYPES = [
  'MEI',
  'LIMITED',
  'INDIVIDUAL',
  'ASSOCIATION',
] as const;

export const ASAAS_TAX_REGIMES = [
  'MEI',
  'NATIONAL_SIMPLE',
  'NORMAL_REGIME',
  'UNKNOWN',
] as const;

export type AsaasCompanyType = (typeof ASAAS_COMPANY_TYPES)[number];
export type AsaasTaxRegime = (typeof ASAAS_TAX_REGIMES)[number];

export const ASAAS_SUBACCOUNT_WEBHOOK_EVENTS = [
  'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_APPROVED',
  'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_AWAITING_APPROVAL',
  'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_PENDING',
  'ACCOUNT_STATUS_BANK_ACCOUNT_INFO_REJECTED',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_APPROVED',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_AWAITING_APPROVAL',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRED',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_EXPIRING_SOON',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_PENDING',
  'ACCOUNT_STATUS_COMMERCIAL_INFO_REJECTED',
  'ACCOUNT_STATUS_DOCUMENT_APPROVED',
  'ACCOUNT_STATUS_DOCUMENT_AWAITING_APPROVAL',
  'ACCOUNT_STATUS_DOCUMENT_PENDING',
  'ACCOUNT_STATUS_DOCUMENT_REJECTED',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_AWAITING_APPROVAL',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_PENDING',
  'ACCOUNT_STATUS_GENERAL_APPROVAL_REJECTED',
] as const;

export interface TenantReceivingAccountLike {
  id?: string | null;
  asaasWalletId?: string | null;
  asaasAccountStatus?: string | null;
}

export interface SubaccountPayloadInput {
  name?: string | null;
  email?: string | null;
  cpfCnpj?: string | null;
  birthDate?: string | null;
  companyType?: string | null;
  taxRegime?: string | null;
  phone?: string | null;
  mobilePhone?: string | null;
  incomeValue?: number | string | null;
  address?: string | null;
  addressNumber?: string | null;
  complement?: string | null;
  province?: string | null;
  postalCode?: string | null;
  site?: string | null;
}

export interface NormalizedSubaccountPayload {
  name: string;
  email: string;
  cpfCnpj: string;
  personType: 'FISICA' | 'JURIDICA';
  birthDate?: string;
  companyType?: AsaasCompanyType;
  taxRegime?: AsaasTaxRegime;
  phone?: string;
  mobilePhone: string;
  incomeValue: number;
  address: string;
  addressNumber: string;
  complement?: string;
  province: string;
  postalCode: string;
  site?: string;
}

export type SplitInstructionResult =
  | { kind: 'SPLIT'; split: PaymentSplitInstruction }
  | {
      kind: 'NOT_APPLICABLE';
      reason: 'PLATFORM_TENANT' | 'ZERO_ORGANIZER_SHARE';
    }
  | {
      kind: 'BLOCKED';
      reason: 'TENANT_NOT_APPROVED' | 'INVALID_OR_SELF_WALLET';
    };

export type AsaasWebhookEventFamily =
  | 'PAYMENT'
  | 'PAYMENT_SPLIT'
  | 'ACCOUNT_STATUS'
  | 'UNKNOWN';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const KNOWN_PAYMENT_EVENTS = new Set([
  'PAYMENT_RECEIVED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_OVERDUE',
  'PAYMENT_EXPIRED',
  'PAYMENT_REFUNDED',
]);

const KNOWN_SPLIT_EVENTS = new Set([
  'PAYMENT_SPLIT_DONE',
  'PAYMENT_SPLIT_CANCELLED',
  'PAYMENT_SPLIT_DIVERGENCE_BLOCK',
  'PAYMENT_SPLIT_DIVERGENCE_BLOCK_FINISHED',
]);

export function isPlatformTenant(tenantId: string | null | undefined): boolean {
  return tenantId === PLATFORM_TENANT_ID;
}

export function isPaidEvent(
  batches: Array<{ price?: number | string | unknown }> | null | undefined,
): boolean {
  if (!Array.isArray(batches) || batches.length === 0) {
    return false;
  }
  return batches.some((batch) => {
    const parsed = Number(batch?.price ?? 0);
    return Number.isFinite(parsed) && parsed > 0;
  });
}

export function isValidUuid(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  return UUID_REGEX.test(value.trim());
}

export function canTenantPublishPaidEvent(
  tenant: TenantReceivingAccountLike | null | undefined,
): boolean {
  if (!tenant?.id) {
    return false;
  }
  if (isPlatformTenant(tenant.id)) {
    return true;
  }
  return (
    tenant.asaasAccountStatus === 'APPROVED' &&
    isValidUuid(tenant.asaasWalletId)
  );
}

export function isValidCpf(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  if (remainder !== Number(digits[9])) {
    return false;
  }

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  return remainder === Number(digits[10]);
}

export function isValidCnpj(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) {
    return false;
  }

  const weightsFirst = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(digits[i]) * weightsFirst[i];
  }
  let remainder = sum % 11;
  const firstCheck = remainder < 2 ? 0 : 11 - remainder;
  if (firstCheck !== Number(digits[12])) {
    return false;
  }

  const weightsSecond = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  sum = 0;
  for (let i = 0; i < 13; i++) {
    sum += Number(digits[i]) * weightsSecond[i];
  }
  remainder = sum % 11;
  const secondCheck = remainder < 2 ? 0 : 11 - remainder;
  return secondCheck === Number(digits[13]);
}

export function isValidCpfCnpj(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11) {
    return isValidCpf(digits);
  }
  if (digits.length === 14) {
    return isValidCnpj(digits);
  }
  return false;
}

export function validateExternalWalletId(
  walletId: string | null | undefined,
  mainWalletId?: string | null,
): { valid: boolean; normalized?: string; error?: string } {
  const trimmed = typeof walletId === 'string' ? walletId.trim() : '';
  if (!isValidUuid(trimmed)) {
    return {
      valid: false,
      error: 'Informe um Wallet ID Asaas válido no formato UUID.',
    };
  }

  const cleanMain =
    typeof mainWalletId === 'string' ? mainWalletId.trim().toLowerCase() : '';
  if (cleanMain && trimmed.toLowerCase() === cleanMain) {
    return {
      valid: false,
      error:
        'O Wallet ID informado pertence à conta principal da plataforma e não pode ser usado como destino de Split.',
    };
  }

  return { valid: true, normalized: trimmed };
}

function isAdultBirthDate(dateStr: string, now: Date): boolean {
  if (!ISO_DATE_REGEX.test(dateStr)) {
    return false;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return false;
  }

  let age = now.getUTCFullYear() - year;
  const currentMonth = now.getUTCMonth() + 1;
  const currentDay = now.getUTCDate();
  if (currentMonth < month || (currentMonth === month && currentDay < day)) {
    age -= 1;
  }
  return age >= 18 && age <= 120;
}

export function validateSubaccountPayload(
  input: SubaccountPayloadInput,
  now: Date = new Date(),
): {
  valid: boolean;
  errors: string[];
  normalized?: NormalizedSubaccountPayload;
} {
  const errors: string[] = [];

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 3 || name.length > 120) {
    errors.push('Nome ou Razão Social deve ter entre 3 e 120 caracteres.');
  }

  const email =
    typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!EMAIL_REGEX.test(email)) {
    errors.push('Informe um e-mail válido para a subconta Asaas.');
  }

  const cpfCnpj =
    typeof input.cpfCnpj === 'string' ? input.cpfCnpj.replace(/\D/g, '') : '';
  if (!isValidCpfCnpj(cpfCnpj)) {
    errors.push('Informe um CPF ou CNPJ válido.');
  }

  const personType: 'FISICA' | 'JURIDICA' =
    cpfCnpj.length === 11 ? 'FISICA' : 'JURIDICA';

  let birthDate: string | undefined;
  let companyType: AsaasCompanyType | undefined;
  let taxRegime: AsaasTaxRegime | undefined;

  if (personType === 'FISICA') {
    const rawBirth =
      typeof input.birthDate === 'string' ? input.birthDate.trim() : '';
    if (!isAdultBirthDate(rawBirth, now)) {
      errors.push(
        'Data de nascimento válida (maior de 18 anos, formato YYYY-MM-DD) é obrigatória para Pessoa Física.',
      );
    } else {
      birthDate = rawBirth;
    }
  } else if (cpfCnpj.length === 14) {
    const rawCompanyType =
      typeof input.companyType === 'string'
        ? input.companyType.trim().toUpperCase()
        : '';
    if (!ASAAS_COMPANY_TYPES.includes(rawCompanyType as AsaasCompanyType)) {
      errors.push(
        'Tipo de empresa obrigatório para CNPJ (MEI, LIMITED, INDIVIDUAL ou ASSOCIATION).',
      );
    } else {
      companyType = rawCompanyType as AsaasCompanyType;
    }

    if (
      input.taxRegime !== null &&
      input.taxRegime !== undefined &&
      String(input.taxRegime).trim() !== ''
    ) {
      const rawTaxRegime = String(input.taxRegime).trim().toUpperCase();
      if (!ASAAS_TAX_REGIMES.includes(rawTaxRegime as AsaasTaxRegime)) {
        errors.push(
          'Regime tributário inválido (use MEI, NATIONAL_SIMPLE, NORMAL_REGIME ou UNKNOWN).',
        );
      } else {
        taxRegime = rawTaxRegime as AsaasTaxRegime;
      }
    }
  }

  const mobilePhone =
    typeof input.mobilePhone === 'string'
      ? input.mobilePhone.replace(/\D/g, '')
      : '';
  if (mobilePhone.length < 10 || mobilePhone.length > 11) {
    errors.push('Telefone celular com DDD (10 ou 11 dígitos) é obrigatório.');
  }

  const rawPhone =
    typeof input.phone === 'string' ? input.phone.replace(/\D/g, '') : '';
  if (rawPhone && (rawPhone.length < 10 || rawPhone.length > 11)) {
    errors.push('Telefone fixo deve conter 10 ou 11 dígitos com DDD.');
  }

  const incomeValue = Number(input.incomeValue);
  if (!Number.isFinite(incomeValue) || incomeValue <= 0) {
    errors.push(
      'Faturamento ou renda mensal (incomeValue) deve ser maior que zero.',
    );
  }

  const address = typeof input.address === 'string' ? input.address.trim() : '';
  if (address.length < 3 || address.length > 200) {
    errors.push('Logradouro do endereço é obrigatório.');
  }

  const addressNumber =
    typeof input.addressNumber === 'string' ? input.addressNumber.trim() : '';
  if (addressNumber.length < 1 || addressNumber.length > 20) {
    errors.push('Número do endereço é obrigatório.');
  }

  const province =
    typeof input.province === 'string' ? input.province.trim() : '';
  if (province.length < 2 || province.length > 100) {
    errors.push('Bairro é obrigatório.');
  }

  const postalCode =
    typeof input.postalCode === 'string'
      ? input.postalCode.replace(/\D/g, '')
      : '';
  if (postalCode.length !== 8) {
    errors.push('CEP válido com 8 dígitos é obrigatório.');
  }

  const complement =
    typeof input.complement === 'string' && input.complement.trim() !== ''
      ? input.complement.trim().slice(0, 100)
      : undefined;

  let site: string | undefined;
  if (typeof input.site === 'string' && input.site.trim() !== '') {
    const trimmedSite = input.site.trim();
    if (!/^https?:\/\/.+/i.test(trimmedSite)) {
      errors.push('URL do site deve começar com http:// ou https://.');
    } else {
      site = trimmedSite;
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      name,
      email,
      cpfCnpj,
      personType,
      ...(birthDate ? { birthDate } : {}),
      ...(companyType ? { companyType } : {}),
      ...(taxRegime ? { taxRegime } : {}),
      ...(rawPhone ? { phone: rawPhone } : {}),
      mobilePhone,
      incomeValue: Math.round((incomeValue + Number.EPSILON) * 100) / 100,
      address,
      addressNumber,
      ...(complement ? { complement } : {}),
      province,
      postalCode,
      ...(site ? { site } : {}),
    },
  };
}

export interface BuildPaymentSplitParams {
  tenant: TenantReceivingAccountLike | null | undefined;
  organizerSplitPercent: number;
  externalReference: string;
  description?: string;
  mainWalletId?: string | null;
}

export function buildPaymentSplitInstruction(
  params: BuildPaymentSplitParams,
): SplitInstructionResult {
  const {
    tenant,
    organizerSplitPercent,
    externalReference,
    description,
    mainWalletId,
  } = params;

  if (isPlatformTenant(tenant?.id)) {
    return { kind: 'NOT_APPLICABLE', reason: 'PLATFORM_TENANT' };
  }

  if (!Number.isFinite(organizerSplitPercent) || organizerSplitPercent <= 0) {
    return { kind: 'NOT_APPLICABLE', reason: 'ZERO_ORGANIZER_SHARE' };
  }

  if (!tenant || tenant.asaasAccountStatus !== 'APPROVED') {
    return { kind: 'BLOCKED', reason: 'TENANT_NOT_APPROVED' };
  }

  const walletCheck = validateExternalWalletId(
    tenant.asaasWalletId,
    mainWalletId,
  );
  if (!walletCheck.valid || !walletCheck.normalized) {
    return { kind: 'BLOCKED', reason: 'INVALID_OR_SELF_WALLET' };
  }

  const clampedPercent =
    Math.round(
      (Math.min(100, organizerSplitPercent) + Number.EPSILON) * 10000,
    ) / 10000;

  return {
    kind: 'SPLIT',
    split: {
      walletId: walletCheck.normalized,
      percentualValue: clampedPercent,
      externalReference,
      ...(description ? { description } : {}),
    },
  };
}

export function classifyAsaasWebhookEvent(
  eventType: string | null | undefined,
): AsaasWebhookEventFamily {
  const normalized = typeof eventType === 'string' ? eventType.trim() : '';
  if (!normalized) {
    return 'UNKNOWN';
  }
  if (normalized.startsWith('ACCOUNT_STATUS_')) {
    return 'ACCOUNT_STATUS';
  }
  if (KNOWN_SPLIT_EVENTS.has(normalized)) {
    return 'PAYMENT_SPLIT';
  }
  if (KNOWN_PAYMENT_EVENTS.has(normalized)) {
    return 'PAYMENT';
  }
  return 'UNKNOWN';
}
