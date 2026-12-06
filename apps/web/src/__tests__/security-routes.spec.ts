import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  tenant: {
    upsert: vi.fn(),
    create: vi.fn(),
  },
  organizerRequest: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
  },
  registration: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  event: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  category: {
    create: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  batch: {
    create: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  systemLog: {
    create: vi.fn(),
  },
  $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(prismaMock)),
}));

const supabaseMock = vi.hoisted(() => ({
  createSignedUploadUrl: vi.fn(),
  getPublicUrl: vi.fn(),
  isConfigured: true,
}));

vi.mock('../lib/server/prisma', () => ({
  prisma: prismaMock,
}));

vi.mock('../lib/server/supabase-admin', () => ({
  get isServiceRoleConfigured() {
    return supabaseMock.isConfigured;
  },
  SUPABASE_BUCKET_NAME: 'events',
  supabaseAdmin: {
    storage: {
      from: () => ({
        createSignedUploadUrl: supabaseMock.createSignedUploadUrl,
        getPublicUrl: supabaseMock.getPublicUrl,
      }),
    },
  },
}));

import {
  hasTenantAccess,
  getOrSyncAuthenticatedUser,
  applyWebSecurityHeaders,
  checkWebRateLimit,
  resetWebRateLimiterForTests,
} from '../lib/server/auth-guard';
import { POST as requestOrganizerPost } from '../pages/api/admin/tornar-organizador';
import { POST as approveOrganizerPost } from '../pages/api/admin/organizadores/aprovar';
import { POST as rejectOrganizerPost } from '../pages/api/admin/organizadores/reprovar';
import { GET as receiptGet } from '../pages/api/registrations/[id]/receipt';
import { POST as uploadUrlPost } from '../pages/api/admin/upload-url';
import { POST as createEventPost } from '../pages/api/eventos';
import { POST as editEventPost } from '../pages/api/admin/eventos/editar';
import { POST as logsPost } from '../pages/api/logs/index';

function buildLocals(options: {
  userId?: string | null;
  clerkEmail?: string;
  firstName?: string;
  lastName?: string;
}) {
  return {
    auth: () => ({ userId: options.userId ?? null }),
    currentUser: async () =>
      options.clerkEmail
        ? {
            emailAddresses: [{ emailAddress: options.clerkEmail }],
            firstName: options.firstName || 'Atleta',
            lastName: options.lastName || 'Teste',
          }
        : null,
  } as any;
}

describe('Web Security Suite (Auth Guard, RBAC, IDOR, SVG Upload, Admin Fee & Logs)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWebRateLimiterForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('auth-guard.ts', () => {
    it('deve validar acesso multi-tenant estritamente por role e tenantId', () => {
      expect(hasTenantAccess({ role: 'ADMIN', tenantId: 'tenant-platform' }, 'tenant-x')).toBe(true);
      expect(hasTenantAccess({ role: 'ORGANIZER', tenantId: 'tenant-a' }, 'tenant-a')).toBe(true);
      expect(hasTenantAccess({ role: 'ORGANIZER', tenantId: 'tenant-a' }, 'tenant-b')).toBe(false);
      expect(hasTenantAccess({ role: 'ORGANIZER', tenantId: null }, 'tenant-a')).toBe(false);
      expect(hasTenantAccess({ role: 'PARTICIPANT', tenantId: 'tenant-a' }, 'tenant-a')).toBe(false);
      expect(hasTenantAccess(null, 'tenant-a')).toBe(false);
    });

    it('deve ignorar usuários excluídos via soft delete (deletedAt !== null)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'user-del',
        email: 'del@test.com',
        name: 'Excluido',
        role: 'PARTICIPANT',
        tenantId: null,
        deletedAt: new Date(),
      });

      const resolved = await getOrSyncAuthenticatedUser(buildLocals({ userId: 'user-del' }));
      expect(resolved).toBeNull();
    });

    it('deve sincronizar novo usuário como PARTICIPANT usando e-mail verificado do Clerk', async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);
      prismaMock.user.create.mockImplementation(async ({ data }: any) => ({
        ...data,
        tenantId: data.tenantId || null,
      }));

      const resolved = await getOrSyncAuthenticatedUser(
        buildLocals({
          userId: 'user-clerk-1',
          clerkEmail: 'Atleta@Exemplo.com',
          firstName: 'Maria',
          lastName: 'Silva',
        }),
      );

      expect(resolved).toEqual({
        id: 'user-clerk-1',
        email: 'atleta@exemplo.com',
        name: 'Maria Silva',
        role: 'PARTICIPANT',
        tenantId: null,
      });
    });

    it('deve aplicar cabeçalhos HTTP de segurança (CSP sem qrserver.com, HSTS, X-Frame-Options DENY)', () => {
      const raw = new Response('ok', { status: 200 });
      const secured = applyWebSecurityHeaders(raw);

      expect(secured.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(secured.headers.get('X-Frame-Options')).toBe('DENY');
      expect(secured.headers.get('Strict-Transport-Security')).toContain('max-age=63072000');
      const csp = secured.headers.get('Content-Security-Policy') || '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).not.toContain('qrserver.com');
    });

    it('deve bloquear excesso de requisições quando rate limiter está ativo', () => {
      vi.stubEnv('ENABLE_RATE_LIMIT_IN_TEST', 'true');

      expect(checkWebRateLimit('ip-test', 2, 60_000).allowed).toBe(true);
      expect(checkWebRateLimit('ip-test', 2, 60_000).allowed).toBe(true);
      const blocked = checkWebRateLimit('ip-test', 2, 60_000);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Onboarding Manual de Organizadores (#4)', () => {
    it('não promove PARTICIPANT imediatamente e ignora email falsificado no body', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'real@atleta.com',
        name: 'Atleta Real',
        role: 'PARTICIPANT',
        tenantId: null,
        deletedAt: null,
      });
      prismaMock.organizerRequest.findUnique.mockResolvedValue(null);
      prismaMock.organizerRequest.upsert.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        organizationName: 'Assessoria Veloz',
        cpfCnpj: '12345678000199',
        status: 'PENDING',
      });

      const req = new Request('http://localhost:4321/api/admin/tornar-organizador', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationName: 'Assessoria Veloz',
          cpfCnpj: '12.345.678/0001-99',
          email: 'nossainscricao@gmail.com', // tentativa de spoofing ignorada
          role: 'ADMIN',
        }),
      });

      const res = await requestOrganizerPost({
        request: req,
        locals: buildLocals({ userId: 'user-1' }),
      } as any);

      expect(res.status).toBe(201);
      const payload = await res.json();
      expect(payload.status).toBe('PENDING');
      expect(prismaMock.tenant.create).not.toHaveBeenCalled();
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it('rejeita aprovação de organizador quando chamado por não-ADMIN (403)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'user-org',
        email: 'org@teste.com',
        name: 'Org',
        role: 'ORGANIZER',
        tenantId: 'tenant-1',
        deletedAt: null,
      });

      const req = new Request('http://localhost:4321/api/admin/organizadores/aprovar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'req-1' }),
      });

      const res = await approveOrganizerPost({
        request: req,
        locals: buildLocals({ userId: 'user-org' }),
      } as any);

      expect(res.status).toBe(403);
    });

    it('permite que ADMIN aprove ou reprove solicitações pendentes', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'admin-1',
        email: 'admin@plataforma.com',
        name: 'Super Admin',
        role: 'ADMIN',
        tenantId: 'tenant-platform',
        deletedAt: null,
      });
      prismaMock.organizerRequest.findUnique.mockResolvedValue({
        id: 'req-1',
        userId: 'user-1',
        organizationName: 'Assessoria Veloz',
        cpfCnpj: '12345678000199',
        status: 'PENDING',
        user: { id: 'user-1', email: 'real@atleta.com' },
      });

      const approveReq = new Request('http://localhost:4321/api/admin/organizadores/aprovar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'req-1' }),
      });

      const approveRes = await approveOrganizerPost({
        request: approveReq,
        locals: buildLocals({ userId: 'admin-1' }),
      } as any);

      expect(approveRes.status).toBe(200);
      expect(prismaMock.tenant.create).toHaveBeenCalledTimes(1);
      expect(prismaMock.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'user-1' },
          data: expect.objectContaining({ role: 'ORGANIZER' }),
        }),
      );

      const rejectReq = new Request('http://localhost:4321/api/admin/organizadores/reprovar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: 'req-1', reason: 'CNPJ divergente' }),
      });

      const rejectRes = await rejectOrganizerPost({
        request: rejectReq,
        locals: buildLocals({ userId: 'admin-1' }),
      } as any);

      expect(rejectRes.status).toBe(200);
      expect(prismaMock.organizerRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'req-1' },
          data: expect.objectContaining({
            status: 'REJECTED',
            rejectionReason: 'CNPJ divergente',
          }),
        }),
      );
    });
  });

  describe('Proteção contra IDOR Cross-Tenant no Comprovante PDF (#5)', () => {
    const sampleRegistration = {
      id: 'reg-victim',
      userId: 'athlete-victim',
      tenantId: 'tenant-victim',
      status: 'CONFIRMED',
      receiptCode: 'SYNC-ABCD2345',
      amountPaid: 100,
      athleteBirthDate: new Date('1995-05-10'),
      athleteGender: 'MASCULINO',
      deletedAt: null,
      metadata: { cpf: '12345678901' },
      event: {
        title: 'Maratona Oficial',
        date: new Date('2027-08-15T08:00:00Z'),
        location: 'Rio de Janeiro',
        hasKit: false,
      },
      category: { name: '10K Geral' },
      batch: { name: '1º Lote' },
      user: { name: 'Atleta Vítima' },
    };

    it('bloqueia ORGANIZER de outro tenant (403)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'org-attacker',
        email: 'attacker@other.com',
        name: 'Outro Org',
        role: 'ORGANIZER',
        tenantId: 'tenant-attacker',
        deletedAt: null,
      });
      prismaMock.registration.findUnique.mockResolvedValue(sampleRegistration);

      const res = await receiptGet({
        params: { id: 'reg-victim' },
        locals: buildLocals({ userId: 'org-attacker' }),
        url: new URL('http://localhost:4321/api/registrations/reg-victim/receipt'),
      } as any);

      expect(res.status).toBe(403);
    });

    it('permite ORGANIZER do mesmo tenant baixar o comprovante (200)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'org-owner',
        email: 'owner@victim.com',
        name: 'Org Dono',
        role: 'ORGANIZER',
        tenantId: 'tenant-victim',
        deletedAt: null,
      });
      prismaMock.registration.findUnique.mockResolvedValue(sampleRegistration);

      const res = await receiptGet({
        params: { id: 'reg-victim' },
        locals: buildLocals({ userId: 'org-owner' }),
        url: new URL('http://localhost:4321/api/registrations/reg-victim/receipt'),
      } as any);

      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/pdf');
    });
  });

  describe('Upload Seguro: Bloqueio de PARTICIPANT, SVG e Path Traversal (#9, #10)', () => {
    it('bloqueia PARTICIPANT comum de gerar signed upload URL (403)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'part-1',
        email: 'p@test.com',
        name: 'Participante',
        role: 'PARTICIPANT',
        tenantId: null,
        deletedAt: null,
      });

      const req = new Request('http://localhost:4321/api/admin/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'banner.png',
          contentType: 'image/png',
          fileSize: 1024,
        }),
      });

      const res = await uploadUrlPost({
        request: req,
        locals: buildLocals({ userId: 'part-1' }),
      } as any);

      expect(res.status).toBe(403);
    });

    it('bloqueia upload de arquivo SVG (Stored XSS) mesmo para ORGANIZER (400)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'org-1',
        email: 'org@test.com',
        name: 'Organizador',
        role: 'ORGANIZER',
        tenantId: 'tenant-1',
        deletedAt: null,
      });

      const req = new Request('http://localhost:4321/api/admin/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'xss.svg',
          contentType: 'image/svg+xml',
          fileSize: 512,
        }),
      });

      const res = await uploadUrlPost({
        request: req,
        locals: buildLocals({ userId: 'org-1' }),
      } as any);

      expect(res.status).toBe(400);
    });

    it('sanitiza Path Traversal na pasta e aceita PNG válido até 5MB', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'org-1',
        email: 'org@test.com',
        name: 'Organizador',
        role: 'ORGANIZER',
        tenantId: 'tenant-1',
        deletedAt: null,
      });
      supabaseMock.createSignedUploadUrl.mockResolvedValue({
        data: { signedUrl: 'https://proj.supabase.co/signed', token: 'tok', path: 'p' },
        error: null,
      });
      supabaseMock.getPublicUrl.mockReturnValue({
        data: { publicUrl: 'https://proj.supabase.co/storage/v1/object/public/events/file.png' },
      });

      const req = new Request('http://localhost:4321/api/admin/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'banner.png',
          folder: '../../etc/passwd',
          contentType: 'image/png',
          fileSize: 2048,
        }),
      });

      const res = await uploadUrlPost({
        request: req,
        locals: buildLocals({ userId: 'org-1' }),
      } as any);

      expect(res.status).toBe(200);
      const uploadedPath = supabaseMock.createSignedUploadUrl.mock.calls[0][0] as string;
      expect(uploadedPath.startsWith('org-1/general/')).toBe(true);
      expect(uploadedPath).not.toContain('..');
    });
  });

  describe('Restrição de Taxa Administrativa a ADMIN (#11)', () => {
    it('rejeita ORGANIZER tentando zerar adminFeeRate na criação ou edição (403)', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'org-1',
        email: 'org@test.com',
        name: 'Organizador',
        role: 'ORGANIZER',
        tenantId: 'tenant-1',
        deletedAt: null,
      });

      const createReq = new Request('http://localhost:4321/api/eventos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Corrida Teste',
          date: '2027-10-10T08:00:00Z',
          availableSlots: 100,
          adminFeeRate: 0,
          categories: [],
        }),
      });

      const createRes = await createEventPost({
        request: createReq,
        locals: buildLocals({ userId: 'org-1' }),
      } as any);
      expect(createRes.status).toBe(403);

      prismaMock.event.findUnique.mockResolvedValue({
        id: 'ev-1',
        tenantId: 'tenant-1',
        status: 'DRAFT',
        adminFeeRate: null,
        deletedAt: null,
      });

      const editReq = new Request('http://localhost:4321/api/admin/eventos/editar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: 'ev-1',
          title: 'Corrida Teste',
          date: '2027-10-10T08:00:00Z',
          availableSlots: 100,
          adminFeeRate: 0,
          categories: [],
        }),
      });

      const editRes = await editEventPost({
        request: editReq,
        locals: buildLocals({ userId: 'org-1' }),
      } as any);
      expect(editRes.status).toBe(403);
    });
  });

  describe('Hardening do Endpoint Público /api/logs (#15)', () => {
    it('rejeita payloads gigantes (> 16KB) com 413 e mascara chaves sensíveis', async () => {
      const hugeReq = new Request('http://localhost:4321/api/logs', {
        method: 'POST',
        body: JSON.stringify({ junk: 'x'.repeat(20_000) }),
      });

      const hugeRes = await logsPost({
        request: hugeReq,
        clientAddress: '127.0.0.1',
      } as any);
      expect(hugeRes.status).toBe(413);

      const cleanReq = new Request('http://localhost:4321/api/logs', {
        method: 'POST',
        body: JSON.stringify({
          message: 'Checkout failed',
          ccv: '999',
          number: '4111111111111111',
          token: 'secret-jwt',
        }),
      });

      const cleanRes = await logsPost({
        request: cleanReq,
        clientAddress: '127.0.0.1',
      } as any);
      expect(cleanRes.status).toBe(200);
      expect(prismaMock.systemLog.create).toHaveBeenCalledWith({
        data: {
          source: 'FRONTEND',
          errorData: {
            message: 'Checkout failed',
            ccv: '[REDACTED]',
            number: '[REDACTED]',
            token: '[REDACTED]',
          },
        },
      });
    });
  });
});
