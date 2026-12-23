import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
  },
  tenant: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  event: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  payment: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  systemLog: {
    create: vi.fn(),
  },
}));

vi.mock('../lib/server/prisma', () => ({
  prisma: prismaMock,
}));

import { resetWebRateLimiterForTests } from '../lib/server/auth-guard';
import {
  createAsaasSubaccount,
  getAsaasSubaccount,
  resendAsaasActivationLink,
  updateAsaasPaymentSplit,
} from '../lib/server/asaas-accounts';
import { POST as createSubaccountPost } from '../pages/api/organizador/conta-recebimento/subconta';
import { POST as linkWalletPost } from '../pages/api/organizador/conta-recebimento/vincular-wallet';
import { POST as resendActivationPost } from '../pages/api/organizador/conta-recebimento/reenviar-ativacao';
import { POST as adminApproveWalletPost } from '../pages/api/admin/asaas/aprovar-wallet';
import { POST as adminSyncSubaccountPost } from '../pages/api/admin/asaas/sincronizar-subconta';
import { POST as adminReprocessSplitPost } from '../pages/api/admin/asaas/reprocessar-split';
import { POST as approveEventPost } from '../pages/api/admin/eventos/aprovar';

const VALID_WALLET = '48548710-9baa-4ec1-a11f-9010193527c6';
const MAIN_WALLET = '0b763922-aa88-4cbe-a567-e3fe8511fa06';
const VALID_CNPJ = '11222333000181';

function buildLocals(userId: string | null) {
  return {
    auth: () => ({ userId }),
    currentUser: async () => null,
  } as any;
}

function buildJsonRequest(body: unknown) {
  return new Request('http://localhost:4321/api/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Asaas Subaccounts, External Wallet, Split Reprocess & Paid Event Guards', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    resetWebRateLimiterForTests();
    vi.stubEnv('ASAAS_API_KEY', '$aact_sandbox_key');
    vi.stubEnv('ASAAS_ENVIRONMENT', 'sandbox');
    vi.stubEnv('ASAAS_MAIN_WALLET_ID', MAIN_WALLET);
    vi.stubEnv('API_PUBLIC_URL', 'https://api.nossainscricao.com.br');
    vi.stubEnv('ASAAS_WEBHOOK_TOKEN', 'whsec_token_with_more_than_32_characters_ok');
    vi.stubEnv('ASAAS_WEBHOOK_ALERT_EMAIL', 'ops@nossainscricao.com.br');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    global.fetch = originalFetch;
  });

  describe('asaas-accounts.ts HTTP client', () => {
    it('creates Non-BaaS subaccount with ACCOUNT_STATUS webhooks and never returns apiKey', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'acc_123',
          walletId: VALID_WALLET,
          email: 'org@corrida.com',
          cpfCnpj: VALID_CNPJ,
          accountNumber: { agency: '0001', account: '1234', accountDigit: '5' },
          accessToken: { apiKey: '$aact_SECRET_NEVER_STORE' },
        }),
      } as Response);

      const res = await createAsaasSubaccount({
        name: 'Corrida BR',
        email: 'org@corrida.com',
        cpfCnpj: VALID_CNPJ,
        personType: 'JURIDICA',
        companyType: 'LIMITED',
        taxRegime: 'NATIONAL_SIMPLE',
        mobilePhone: '11999998888',
        incomeValue: 20000,
        address: 'Av Paulista',
        addressNumber: '100',
        province: 'Bela Vista',
        postalCode: '01310100',
      });

      expect(res.id).toBe('acc_123');
      expect(res.walletId).toBe(VALID_WALLET);
      expect(res.webhookRegistered).toBe(true);
      expect(JSON.stringify(res)).not.toContain('SECRET_NEVER_STORE');
      expect(global.fetch).toHaveBeenCalledWith(
        'https://api-sandbox.asaas.com/v3/accounts',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'User-Agent': 'NossaInscricao-SyncFlow/1.0',
            access_token: '$aact_sandbox_key',
          }),
          body: expect.stringContaining(
            '"url":"https://api.nossainscricao.com.br/api/webhooks/asaas"',
          ),
        }),
      );
      expect(global.fetch).toHaveBeenCalledWith(
        'https://api-sandbox.asaas.com/v3/accounts',
        expect.objectContaining({
          body: expect.stringContaining('ACCOUNT_STATUS_GENERAL_APPROVAL_APPROVED'),
        }),
      );
    });

    it('avoids double /api in webhook URL, strips outer quotes on ASAAS_API_KEY, and surfaces plain-text error details', async () => {
      vi.stubEnv('ASAAS_API_KEY', '"$aact_quoted_key"');
      vi.stubEnv('API_PUBLIC_URL', 'https://api.nossainscricao.com.br/api/');

      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'acc_quoted',
          walletId: VALID_WALLET,
          email: 'org@corrida.com',
          cpfCnpj: VALID_CNPJ,
        }),
      } as Response);

      await createAsaasSubaccount({
        name: 'Corrida BR',
        email: 'org@corrida.com',
        cpfCnpj: VALID_CNPJ,
        personType: 'JURIDICA',
        companyType: 'LIMITED',
        mobilePhone: '11999998888',
        incomeValue: 20000,
        address: 'Av Paulista',
        addressNumber: '100',
        province: 'Bela Vista',
        postalCode: '01310100',
      });

      expect(global.fetch).toHaveBeenCalledWith(
        'https://api-sandbox.asaas.com/v3/accounts',
        expect.objectContaining({
          headers: expect.objectContaining({
            'User-Agent': 'NossaInscricao-SyncFlow/1.0',
            access_token: '$aact_quoted_key',
          }),
          body: expect.stringContaining(
            '"url":"https://api.nossainscricao.com.br/api/webhooks/asaas"',
          ),
        }),
      );

      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: async () => 'Acesso negado. Code: 999888',
      } as Response);

      await expect(getAsaasSubaccount('acc_denied')).rejects.toThrow(
        'Não foi possível consultar a subconta Asaas (403). (Acesso negado. Code: 999888)',
      );
    });

    it('enforces webhook config in production and blocks empty split updates', async () => {
      vi.stubEnv('ASAAS_ENVIRONMENT', 'production');
      vi.stubEnv('ASAAS_WEBHOOK_TOKEN', 'short_token');

      await expect(
        createAsaasSubaccount({
          name: 'Corrida BR',
          email: 'org@corrida.com',
          cpfCnpj: VALID_CNPJ,
          personType: 'JURIDICA',
          companyType: 'LIMITED',
          mobilePhone: '11999998888',
          incomeValue: 20000,
          address: 'Av Paulista',
          addressNumber: '100',
          province: 'Bela Vista',
          postalCode: '01310100',
        }),
      ).rejects.toThrow(/Configuração obrigatória de webhooks/);

      await expect(updateAsaasPaymentSplit('pay_1', [])).rejects.toThrow(
        /ao menos um destinatário/,
      );
    });

    it('handles getSubaccount, resendActivationLink and Asaas JSON error parsing', async () => {
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'acc_1',
          walletId: VALID_WALLET,
          email: 'a@b.com',
          cpfCnpj: VALID_CNPJ,
          commercialInfoExpiration: { isExpired: false },
        }),
      } as Response);
      const sub = await getAsaasSubaccount('acc_1');
      expect(sub.walletId).toBe(VALID_WALLET);

      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            errors: [{ code: 'invalid_action', description: 'Link já reenviado.' }],
          }),
      } as Response);
      await expect(resendAsaasActivationLink('acc_1')).rejects.toThrow(
        'Link já reenviado.',
      );
    });
  });

  describe('Organizer routes: /api/organizador/conta-recebimento/*', () => {
    it('creates subaccount for authenticated ORGANIZER and persists PENDING status without apiKey', async () => {
      prismaMock.user.findUnique.mockResolvedValueOnce({
        id: 'usr_org',
        email: 'org@corrida.com',
        name: 'Org',
        role: 'ORGANIZER',
        tenantId: 'ten_1',
      });
      prismaMock.tenant.findUnique.mockResolvedValueOnce({
        id: 'ten_1',
        name: 'Corrida BR',
        asaasAccountId: null,
        asaasWalletId: null,
        asaasAccountStatus: 'NOT_CONFIGURED',
        deletedAt: null,
      });
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'acc_new_1',
          walletId: VALID_WALLET,
          email: 'org@corrida.com',
          cpfCnpj: VALID_CNPJ,
          accessToken: { apiKey: '$aact_hidden' },
        }),
      } as Response);
      prismaMock.tenant.update.mockResolvedValueOnce({
        id: 'ten_1',
        asaasAccountId: 'acc_new_1',
        asaasWalletId: VALID_WALLET,
        asaasAccountMode: 'SUBACCOUNT',
        asaasAccountStatus: 'PENDING',
      });

      const res = await createSubaccountPost({
        request: buildJsonRequest({
          cpfCnpj: VALID_CNPJ,
          companyType: 'LIMITED',
          mobilePhone: '11999998888',
          incomeValue: 15000,
          address: 'Rua A',
          addressNumber: '12',
          province: 'Centro',
          postalCode: '01001000',
        }),
        locals: buildLocals('usr_org'),
      } as any);

      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.asaasAccountStatus).toBe('PENDING');
      expect(JSON.stringify(data)).not.toContain('$aact_hidden');
    });

    it('links external walletId with AWAITING_APPROVAL lock and rejects self-wallet or conflict', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'usr_org',
        email: 'org@corrida.com',
        name: 'Org',
        role: 'ORGANIZER',
        tenantId: 'ten_1',
      });
      prismaMock.tenant.findUnique.mockResolvedValue({
        id: 'ten_1',
        asaasAccountMode: 'NONE',
        asaasAccountId: null,
        deletedAt: null,
      });

      // Self-wallet blocked
      const selfRes = await linkWalletPost({
        request: buildJsonRequest({ walletId: MAIN_WALLET }),
        locals: buildLocals('usr_org'),
      } as any);
      expect(selfRes.status).toBe(400);

      // Conflict with another tenant
      prismaMock.tenant.findFirst.mockResolvedValueOnce({ id: 'ten_other' });
      const conflictRes = await linkWalletPost({
        request: buildJsonRequest({ walletId: VALID_WALLET }),
        locals: buildLocals('usr_org'),
      } as any);
      expect(conflictRes.status).toBe(409);

      // Valid -> AWAITING_APPROVAL
      prismaMock.tenant.findFirst.mockResolvedValueOnce(null);
      prismaMock.tenant.update.mockResolvedValueOnce({
        id: 'ten_1',
        asaasWalletId: VALID_WALLET,
        asaasAccountMode: 'EXTERNAL_WALLET',
        asaasAccountStatus: 'AWAITING_APPROVAL',
      });
      const okRes = await linkWalletPost({
        request: buildJsonRequest({ walletId: VALID_WALLET }),
        locals: buildLocals('usr_org'),
      } as any);
      expect(okRes.status).toBe(200);
      expect((await okRes.json()).asaasAccountStatus).toBe('AWAITING_APPROVAL');
    });

    it('enforces single-resend limit and tenant access on reenviar-ativacao', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'usr_org',
        email: 'org@corrida.com',
        name: 'Org',
        role: 'ORGANIZER',
        tenantId: 'ten_1',
      });
      prismaMock.tenant.findUnique.mockResolvedValueOnce({
        id: 'ten_1',
        asaasAccountMode: 'SUBACCOUNT',
        asaasAccountId: 'acc_1',
        asaasAccountStatus: 'PENDING',
        asaasActivationResentAt: new Date(),
        deletedAt: null,
      });

      const alreadyResent = await resendActivationPost({
        request: buildJsonRequest({}),
        locals: buildLocals('usr_org'),
      } as any);
      expect(alreadyResent.status).toBe(409);

      prismaMock.tenant.findUnique.mockResolvedValueOnce({
        id: 'ten_1',
        asaasAccountMode: 'SUBACCOUNT',
        asaasAccountId: 'acc_1',
        asaasAccountStatus: 'PENDING',
        asaasActivationResentAt: null,
        deletedAt: null,
      });
      global.fetch = vi.fn().mockResolvedValueOnce({ ok: true } as Response);
      prismaMock.tenant.update.mockResolvedValueOnce({});

      const ok = await resendActivationPost({
        request: buildJsonRequest({}),
        locals: buildLocals('usr_org'),
      } as any);
      expect(ok.status).toBe(200);
    });
  });

  describe('Admin Asaas routes & Paid Event Approval Guard', () => {
    it('blocks non-admin access (403) on all /api/admin/asaas/* routes', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'usr_org',
        email: 'org@corrida.com',
        role: 'ORGANIZER',
        tenantId: 'ten_1',
      });

      expect(
        (
          await adminApproveWalletPost({
            request: buildJsonRequest({ tenantId: 'ten_1' }),
            locals: buildLocals('usr_org'),
          } as any)
        ).status,
      ).toBe(403);

      expect(
        (
          await adminSyncSubaccountPost({
            request: buildJsonRequest({ tenantId: 'ten_1' }),
            locals: buildLocals('usr_org'),
          } as any)
        ).status,
      ).toBe(403);

      expect(
        (
          await adminReprocessSplitPost({
            request: buildJsonRequest({ paymentId: 'pay_1' }),
            locals: buildLocals('usr_org'),
          } as any)
        ).status,
      ).toBe(403);
    });

    it('approves external wallet, syncs subaccount, and reprocesses diverged split as ADMIN', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'usr_admin',
        email: 'admin@syncflow.com',
        role: 'ADMIN',
        tenantId: 'tenant-platform',
      });

      // 1. Approve external wallet
      prismaMock.tenant.findUnique.mockResolvedValueOnce({
        id: 'ten_1',
        asaasAccountId: null,
        asaasWalletId: VALID_WALLET,
        asaasAccountMode: 'EXTERNAL_WALLET',
        asaasConfiguredAt: new Date(),
        deletedAt: null,
      });
      prismaMock.tenant.findFirst.mockResolvedValueOnce(null);
      prismaMock.tenant.update.mockResolvedValueOnce({
        id: 'ten_1',
        asaasWalletId: VALID_WALLET,
        asaasAccountMode: 'EXTERNAL_WALLET',
        asaasAccountStatus: 'APPROVED',
      });
      const approveRes = await adminApproveWalletPost({
        request: buildJsonRequest({ tenantId: 'ten_1', action: 'APPROVE' }),
        locals: buildLocals('usr_admin'),
      } as any);
      expect(approveRes.status).toBe(200);
      expect((await approveRes.json()).asaasAccountStatus).toBe('APPROVED');

      // 2. Sync subaccount
      prismaMock.tenant.findUnique.mockResolvedValueOnce({
        id: 'ten_2',
        asaasAccountId: 'acc_2',
        asaasWalletId: VALID_WALLET,
        deletedAt: null,
      });
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'acc_2',
          walletId: VALID_WALLET,
          email: 't2@test.com',
          cpfCnpj: VALID_CNPJ,
          commercialInfoExpiration: { isExpired: false },
        }),
      } as Response);
      prismaMock.tenant.update.mockResolvedValueOnce({
        id: 'ten_2',
        asaasAccountId: 'acc_2',
        asaasWalletId: VALID_WALLET,
        asaasCommercialInfoExpired: false,
      });
      const syncRes = await adminSyncSubaccountPost({
        request: buildJsonRequest({ tenantId: 'ten_2' }),
        locals: buildLocals('usr_admin'),
      } as any);
      expect(syncRes.status).toBe(200);

      // 3. Reprocess split
      prismaMock.payment.findUnique.mockResolvedValueOnce({
        id: 'pay_db_div',
        registrationId: 'reg_div',
        gatewayPaymentId: 'pay_asaas_div',
        splitWalletId: VALID_WALLET,
        splitPercentualValue: 90,
        asaasSplitId: 'spl_old',
        tenant: { asaasWalletId: VALID_WALLET },
      });
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'pay_asaas_div',
          split: [{ id: 'spl_new', status: 'PENDING' }],
        }),
      } as Response);
      prismaMock.payment.update.mockResolvedValueOnce({
        id: 'pay_db_div',
        splitStatus: 'PENDING',
        asaasSplitId: 'spl_new',
      });
      prismaMock.systemLog.create.mockResolvedValueOnce({});

      const reprocessRes = await adminReprocessSplitPost({
        request: buildJsonRequest({
          paymentId: 'pay_db_div',
          percentualValue: 85.5,
        }),
        locals: buildLocals('usr_admin'),
      } as any);
      expect(reprocessRes.status).toBe(200);
      expect(prismaMock.systemLog.create).toHaveBeenCalled();
    });

    it('blocks paid event approval (422) when tenant account is not APPROVED, allows free events and approved/platform tenants', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'usr_admin',
        email: 'admin@syncflow.com',
        role: 'ADMIN',
        tenantId: 'tenant-platform',
      });

      // 1. Paid event + PENDING tenant -> 422
      prismaMock.event.findUnique.mockResolvedValueOnce({
        id: 'evt_paid_blocked',
        status: 'DRAFT',
        deletedAt: null,
        batches: [{ price: 100 }],
        tenant: {
          id: 'ten_1',
          asaasAccountStatus: 'PENDING',
          asaasWalletId: VALID_WALLET,
        },
      });
      const blockedRes = await approveEventPost({
        request: buildJsonRequest({ eventId: 'evt_paid_blocked' }),
        locals: buildLocals('usr_admin'),
      } as any);
      expect(blockedRes.status).toBe(422);
      expect((await blockedRes.json()).code).toBe(
        'TENANT_RECEIVING_ACCOUNT_NOT_APPROVED',
      );

      // 2. Free event + NOT_CONFIGURED tenant -> 200
      prismaMock.event.findUnique.mockResolvedValueOnce({
        id: 'evt_free_ok',
        status: 'DRAFT',
        deletedAt: null,
        batches: [{ price: 0 }],
        tenant: {
          id: 'ten_1',
          asaasAccountStatus: 'NOT_CONFIGURED',
          asaasWalletId: null,
        },
      });
      prismaMock.event.update.mockResolvedValueOnce({
        id: 'evt_free_ok',
        status: 'PUBLISHED',
      });
      const freeRes = await approveEventPost({
        request: buildJsonRequest({ eventId: 'evt_free_ok' }),
        locals: buildLocals('usr_admin'),
      } as any);
      expect(freeRes.status).toBe(200);

      // 3. Paid event + APPROVED tenant -> 200
      prismaMock.event.findUnique.mockResolvedValueOnce({
        id: 'evt_paid_ok',
        status: 'DRAFT',
        deletedAt: null,
        batches: [{ price: 150 }],
        tenant: {
          id: 'ten_1',
          asaasAccountStatus: 'APPROVED',
          asaasWalletId: VALID_WALLET,
        },
      });
      prismaMock.event.update.mockResolvedValueOnce({
        id: 'evt_paid_ok',
        status: 'PUBLISHED',
      });
      const approvedRes = await approveEventPost({
        request: buildJsonRequest({ eventId: 'evt_paid_ok' }),
        locals: buildLocals('usr_admin'),
      } as any);
      expect(approvedRes.status).toBe(200);
    });
  });
});
