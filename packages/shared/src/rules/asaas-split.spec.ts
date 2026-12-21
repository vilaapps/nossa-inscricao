import { describe, it, expect } from 'vitest';
import {
  PLATFORM_TENANT_ID,
  isPlatformTenant,
  isPaidEvent,
  isValidUuid,
  canTenantPublishPaidEvent,
  isValidCpf,
  isValidCnpj,
  isValidCpfCnpj,
  validateExternalWalletId,
  validateSubaccountPayload,
  buildPaymentSplitInstruction,
  classifyAsaasWebhookEvent,
} from './asaas-split';

const VALID_WALLET = '48548710-9baa-4ec1-a11f-9010193527c6';
const MAIN_WALLET = '0b763922-aa88-4cbe-a567-e3fe8511fa06';
const VALID_CPF = '52998224725';
const VALID_CNPJ = '11222333000181';

describe('isPlatformTenant & isPaidEvent & isValidUuid', () => {
  it('identifies platform tenant accurately', () => {
    expect(isPlatformTenant(PLATFORM_TENANT_ID)).toBe(true);
    expect(isPlatformTenant('tenant-123')).toBe(false);
    expect(isPlatformTenant(null)).toBe(false);
  });

  it('detects paid vs free events from batches', () => {
    expect(isPaidEvent(null)).toBe(false);
    expect(isPaidEvent([])).toBe(false);
    expect(isPaidEvent([{ price: 0 }, { price: '0.00' }])).toBe(false);
    expect(isPaidEvent([{ price: undefined }])).toBe(false);
    expect(isPaidEvent([{ price: 0 }, { price: '49.90' }])).toBe(true);
  });

  it('validates UUID format', () => {
    expect(isValidUuid(VALID_WALLET)).toBe(true);
    expect(isValidUuid('not-a-uuid')).toBe(false);
    expect(isValidUuid(null)).toBe(false);
  });
});

describe('canTenantPublishPaidEvent', () => {
  it('allows platform tenant without external wallet', () => {
    expect(
      canTenantPublishPaidEvent({
        id: PLATFORM_TENANT_ID,
        asaasAccountStatus: 'NOT_CONFIGURED',
        asaasWalletId: null,
      }),
    ).toBe(true);
  });

  it('requires APPROVED status and valid walletId for partner tenants', () => {
    expect(canTenantPublishPaidEvent(null)).toBe(false);
    expect(
      canTenantPublishPaidEvent({
        id: 'tenant-1',
        asaasAccountStatus: 'PENDING',
        asaasWalletId: VALID_WALLET,
      }),
    ).toBe(false);
    expect(
      canTenantPublishPaidEvent({
        id: 'tenant-1',
        asaasAccountStatus: 'APPROVED',
        asaasWalletId: 'invalid',
      }),
    ).toBe(false);
    expect(
      canTenantPublishPaidEvent({
        id: 'tenant-1',
        asaasAccountStatus: 'APPROVED',
        asaasWalletId: VALID_WALLET,
      }),
    ).toBe(true);
  });
});

describe('CPF / CNPJ validators', () => {
  it('validates CPF digits and check digits', () => {
    expect(isValidCpf(VALID_CPF)).toBe(true);
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
    expect(isValidCpf('52998224715')).toBe(false); // first check digit wrong
    expect(isValidCpf('52998224724')).toBe(false); // second check digit wrong
    // CPF with remainder === 10 -> 0 branch (e.g., 12345678909 has check digits 0 and 9)
    expect(isValidCpf('12345678909')).toBe(true);
    expect(isValidCpf('00000000191')).toBe(true);
    // CPF where second digit remainder === 10 -> 0 (e.g. 11144477735 -> let's test 10000000010? compute: 71428793860)
    expect(isValidCpf('71428793860')).toBe(true);
    expect(isValidCpf('00000005070')).toBe(true);
  });

  it('validates CNPJ digits and check digits', () => {
    expect(isValidCnpj(VALID_CNPJ)).toBe(true);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('00000000000000')).toBe(false);
    expect(isValidCnpj('1234567890123')).toBe(false);
    expect(isValidCnpj('11222333000191')).toBe(false); // first check digit wrong
    expect(isValidCnpj('11222333000182')).toBe(false); // second check digit wrong
    // CNPJ where remainder < 2 -> check digit 0 (e.g. 11444777000161 -> test 00000000000191 and 11222333000181; 19131243000197; 04252011000110 has second check 0; 11000000000101? let's test real CNPJ with 0 check digits: 00038166000105 -> d1=0, 45997418000153)
    expect(isValidCnpj('00038166000105')).toBe(true);
    expect(isValidCnpj('04252011000110')).toBe(true);
  });

  it('dispatches CPF/CNPJ by digit length', () => {
    expect(isValidCpfCnpj(VALID_CPF)).toBe(true);
    expect(isValidCpfCnpj(VALID_CNPJ)).toBe(true);
    expect(isValidCpfCnpj('12345')).toBe(false);
  });
});

describe('validateExternalWalletId', () => {
  it('accepts valid external wallet different from main wallet', () => {
    const res = validateExternalWalletId(` ${VALID_WALLET} `, MAIN_WALLET);
    expect(res).toEqual({ valid: true, normalized: VALID_WALLET });
  });

  it('rejects invalid UUID and self-wallet', () => {
    expect(validateExternalWalletId('abc').valid).toBe(false);
    expect(validateExternalWalletId(null).valid).toBe(false);
    expect(
      validateExternalWalletId(MAIN_WALLET.toUpperCase(), MAIN_WALLET).valid,
    ).toBe(false);
  });
});

describe('validateSubaccountPayload', () => {
  const fixedNow = new Date('2026-06-15T12:00:00Z');

  it('validates and normalizes a valid PJ subaccount payload', () => {
    const res = validateSubaccountPayload(
      {
        name: 'Corrida Brasil LTDA',
        email: 'FINANCEIRO@CORRIDABRASIL.COM.BR ',
        cpfCnpj: '11.222.333/0001-81',
        companyType: 'limited',
        taxRegime: 'national_simple',
        phone: '(11) 3230-0606',
        mobilePhone: '(11) 99336-7861',
        incomeValue: '25000.50',
        address: 'Av. Paulista',
        addressNumber: '1000',
        complement: 'Sala 502',
        province: 'Bela Vista',
        postalCode: '01310-100',
        site: 'https://corridabrasil.com.br',
      },
      fixedNow,
    );

    expect(res.valid).toBe(true);
    expect(res.normalized).toEqual({
      name: 'Corrida Brasil LTDA',
      email: 'financeiro@corridabrasil.com.br',
      cpfCnpj: VALID_CNPJ,
      personType: 'JURIDICA',
      companyType: 'LIMITED',
      taxRegime: 'NATIONAL_SIMPLE',
      phone: '1132300606',
      mobilePhone: '11993367861',
      incomeValue: 25000.5,
      address: 'Av. Paulista',
      addressNumber: '1000',
      complement: 'Sala 502',
      province: 'Bela Vista',
      postalCode: '01310100',
      site: 'https://corridabrasil.com.br',
    });
  });

  it('validates a valid PF subaccount payload with birthDate >= 18 years', () => {
    const res = validateSubaccountPayload(
      {
        name: 'João Silva',
        email: 'joao@example.com',
        cpfCnpj: VALID_CPF,
        birthDate: '1990-08-20',
        mobilePhone: '11988887777',
        incomeValue: 8000,
        address: 'Rua das Flores',
        addressNumber: '42',
        province: 'Centro',
        postalCode: '89223005',
      },
      fixedNow,
    );

    expect(res.valid).toBe(true);
    expect(res.normalized?.personType).toBe('FISICA');
    expect(res.normalized?.birthDate).toBe('1990-08-20');
    expect(res.normalized?.companyType).toBeUndefined();
  });

  it('rejects PF with underage, invalid calendar date, or bad format', () => {
    const underage = validateSubaccountPayload(
      {
        name: 'Jovem Atleta',
        email: 'jovem@example.com',
        cpfCnpj: VALID_CPF,
        birthDate: '2008-06-16', // 17 anos na data fixedNow (mesmo mês, dia posterior)
        mobilePhone: '11988887777',
        incomeValue: 3000,
        address: 'Rua A',
        addressNumber: '10',
        province: 'Centro',
        postalCode: '01001000',
      },
      fixedNow,
    );
    expect(underage.valid).toBe(false);

    const invalidCalendar = validateSubaccountPayload(
      {
        name: 'Data Invalida',
        email: 'data@example.com',
        cpfCnpj: VALID_CPF,
        birthDate: '1995-02-30',
        mobilePhone: '11988887777',
        incomeValue: 3000,
        address: 'Rua A',
        addressNumber: '10',
        province: 'Centro',
        postalCode: '01001000',
      },
      fixedNow,
    );
    expect(invalidCalendar.valid).toBe(false);

    const badFormat = validateSubaccountPayload(
      {
        name: 'Data Formato',
        email: 'data2@example.com',
        cpfCnpj: VALID_CPF,
        birthDate: '20/08/1990',
        mobilePhone: '11988887777',
        incomeValue: 3000,
        address: 'Rua A',
        addressNumber: '10',
        province: 'Centro',
        postalCode: '01001000',
      },
      fixedNow,
    );
    expect(badFormat.valid).toBe(false);
  });

  it('rejects missing/invalid PJ fields, phone, income, address, cep and site', () => {
    const res = validateSubaccountPayload({
      name: 'AB',
      email: 'not-email',
      cpfCnpj: VALID_CNPJ,
      companyType: 'INVALID_TYPE',
      taxRegime: 'INVALID_REGIME',
      phone: '123',
      mobilePhone: '999',
      incomeValue: 0,
      address: 'R',
      addressNumber: '',
      province: 'A',
      postalCode: '123',
      site: 'ftp://invalid.com',
    });

    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(10);
  });

  it('handles empty/null inputs, missing PF birthDate, and missing PJ companyType without crashing', () => {
    const res = validateSubaccountPayload({});
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(7);

    const pfMissingBirth = validateSubaccountPayload({ cpfCnpj: VALID_CPF });
    expect(pfMissingBirth.valid).toBe(false);

    const pjMissingCompany = validateSubaccountPayload({ cpfCnpj: VALID_CNPJ });
    expect(pjMissingCompany.valid).toBe(false);
  });
});

describe('buildPaymentSplitInstruction', () => {
  it('returns NOT_APPLICABLE for platform tenant or zero organizer share', () => {
    expect(
      buildPaymentSplitInstruction({
        tenant: { id: PLATFORM_TENANT_ID },
        organizerSplitPercent: 90,
        externalReference: 'reg-1',
      }),
    ).toEqual({ kind: 'NOT_APPLICABLE', reason: 'PLATFORM_TENANT' });

    expect(
      buildPaymentSplitInstruction({
        tenant: {
          id: 'tenant-1',
          asaasAccountStatus: 'APPROVED',
          asaasWalletId: VALID_WALLET,
        },
        organizerSplitPercent: 0,
        externalReference: 'reg-1',
      }),
    ).toEqual({ kind: 'NOT_APPLICABLE', reason: 'ZERO_ORGANIZER_SHARE' });
  });

  it('returns BLOCKED when tenant is not approved or wallet is invalid/self', () => {
    expect(
      buildPaymentSplitInstruction({
        tenant: {
          id: 'tenant-1',
          asaasAccountStatus: 'PENDING',
          asaasWalletId: VALID_WALLET,
        },
        organizerSplitPercent: 90,
        externalReference: 'reg-1',
      }),
    ).toEqual({ kind: 'BLOCKED', reason: 'TENANT_NOT_APPROVED' });

    expect(
      buildPaymentSplitInstruction({
        tenant: {
          id: 'tenant-1',
          asaasAccountStatus: 'APPROVED',
          asaasWalletId: MAIN_WALLET,
        },
        organizerSplitPercent: 90,
        externalReference: 'reg-1',
        mainWalletId: MAIN_WALLET,
      }),
    ).toEqual({ kind: 'BLOCKED', reason: 'INVALID_OR_SELF_WALLET' });
  });

  it('returns SPLIT instruction with clamped 4-decimal percentage', () => {
    expect(
      buildPaymentSplitInstruction({
        tenant: {
          id: 'tenant-1',
          asaasAccountStatus: 'APPROVED',
          asaasWalletId: VALID_WALLET,
        },
        organizerSplitPercent: 85.714285,
        externalReference: 'reg-1',
        description: 'Repasse Corrida 5K',
        mainWalletId: MAIN_WALLET,
      }),
    ).toEqual({
      kind: 'SPLIT',
      split: {
        walletId: VALID_WALLET,
        percentualValue: 85.7143,
        externalReference: 'reg-1',
        description: 'Repasse Corrida 5K',
      },
    });

    expect(
      buildPaymentSplitInstruction({
        tenant: {
          id: 'tenant-1',
          asaasAccountStatus: 'APPROVED',
          asaasWalletId: VALID_WALLET,
        },
        organizerSplitPercent: 90,
        externalReference: 'reg-2',
      }),
    ).toEqual({
      kind: 'SPLIT',
      split: {
        walletId: VALID_WALLET,
        percentualValue: 90,
        externalReference: 'reg-2',
      },
    });
  });
});

describe('classifyAsaasWebhookEvent', () => {
  it('classifies account status, split, payment and unknown events', () => {
    expect(
      classifyAsaasWebhookEvent('ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED'),
    ).toBe('ACCOUNT_STATUS');
    expect(classifyAsaasWebhookEvent('PAYMENT_SPLIT_DONE')).toBe(
      'PAYMENT_SPLIT',
    );
    expect(classifyAsaasWebhookEvent('PAYMENT_SPLIT_DIVERGENCE_BLOCK')).toBe(
      'PAYMENT_SPLIT',
    );
    expect(classifyAsaasWebhookEvent('PAYMENT_RECEIVED')).toBe('PAYMENT');
    expect(classifyAsaasWebhookEvent('PAYMENT_REFUNDED')).toBe('PAYMENT');
    expect(classifyAsaasWebhookEvent('PAYMENT_CREATED')).toBe('UNKNOWN');
    expect(classifyAsaasWebhookEvent('')).toBe('UNKNOWN');
    expect(classifyAsaasWebhookEvent(null)).toBe('UNKNOWN');
  });
});
