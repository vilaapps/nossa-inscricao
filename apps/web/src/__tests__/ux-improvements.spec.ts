import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';

const prismaMock = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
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
  },
  batch: {
    create: vi.fn(),
  },
  registration: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(prismaMock)),
}));

vi.mock('../lib/server/prisma', () => ({
  prisma: prismaMock,
}));

import { applyWebSecurityHeaders, resetWebRateLimiterForTests } from '../lib/server/auth-guard';
import { POST as createEventPost } from '../pages/api/eventos';
import { GET as receiptGet } from '../pages/api/registrations/[id]/receipt';
import EventShareModal from '../components/react/EventShareModal';
import RegistrationForm from '../components/react/RegistrationForm';
import { formatPriceOrFree, buildEventSharePayload } from '@syncflow/shared';

function buildLocals(userId: string) {
  return {
    auth: () => ({ userId }),
    currentUser: async () => null,
  } as any;
}

describe('UX & Event Improvements Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWebRateLimiterForTests();
  });

  describe('1. Isolamento de Headers para Rota Pública /embed/*', () => {
    it('mantém X-Frame-Options DENY e frame-ancestors none nas rotas normais', () => {
      const res = applyWebSecurityHeaders(new Response('ok', { status: 200 }));
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    });

    it('remove X-Frame-Options e libera frame-ancestors * exclusivamente quando allowFrameEmbed=true', () => {
      const base = new Response('embed', {
        status: 200,
        headers: { 'X-Frame-Options': 'DENY' },
      });
      const res = applyWebSecurityHeaders(base, { allowFrameEmbed: true });
      expect(res.headers.get('X-Frame-Options')).toBeNull();
      expect(res.headers.get('Content-Security-Policy')).toContain('frame-ancestors *');
    });
  });

  describe('2. Criação de Categoria OUTROS e Comprovante PDF para Gênero OUTROS', () => {
    it('permite organizador criar evento com categoria exclusiva para o gênero OUTROS', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'org-1',
        email: 'org@eventos.com',
        name: 'Organizador Oficial',
        role: 'ORGANIZER',
        tenantId: 'tenant-1',
        deletedAt: null,
      });
      prismaMock.event.findUnique.mockResolvedValue(null);
      prismaMock.event.create.mockResolvedValue({ id: 'evt-outros-1' });
      prismaMock.category.create.mockResolvedValue({ id: 'cat-outros-1' });
      prismaMock.batch.create.mockResolvedValue({ id: 'bat-1' });

      const futureStart = new Date(Date.now() + 86_400_000).toISOString();
      const futureEnd = new Date(Date.now() + 10 * 86_400_000).toISOString();
      const futureEvent = new Date(Date.now() + 15 * 86_400_000).toISOString();

      const req = new Request('http://localhost:4321/api/eventos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Corrida Inclusiva 2027',
          date: futureEvent,
          availableSlots: 100,
          categories: [
            {
              name: '5K Categoria Outros',
              gender: 'OUTROS',
              slots: 50,
              batches: [
                {
                  name: '1º Lote Gratuito',
                  type: 'DATE',
                  position: 1,
                  price: '0',
                  startDate: futureStart,
                  endDate: futureEnd,
                },
              ],
            },
          ],
        }),
      });

      const res = await createEventPost({
        request: req,
        locals: buildLocals('org-1'),
      } as any);

      expect(res.status).toBe(201);
      expect(prismaMock.category.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: '5K Categoria Outros',
            gender: 'OUTROS',
          }),
        }),
      );
    });

    it('gera comprovante PDF válido para inscrição gratuita com athleteGender OUTROS', async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        id: 'ath-outros',
        email: 'atleta@teste.com',
        name: 'Alex Souza',
        role: 'PARTICIPANT',
        tenantId: null,
        deletedAt: null,
      });
      prismaMock.registration.findUnique.mockResolvedValue({
        id: 'reg-outros-1',
        userId: 'ath-outros',
        tenantId: 'tenant-1',
        status: 'CONFIRMED',
        receiptCode: 'SYNC-OUTROS99',
        amountPaid: 0,
        athleteBirthDate: new Date('1998-03-15'),
        athleteGender: 'OUTROS',
        deletedAt: null,
        metadata: { cpf: '12345678901' },
        event: {
          title: 'Treinão de Natal Canela Verde',
          date: new Date('2026-12-25T08:00:00Z'),
          location: 'Vila Velha - ES',
          hasKit: false,
        },
        category: { name: '5K Livre' },
        batch: { name: '1º Lote' },
        user: { name: 'Alex Souza' },
      });

      const res = await receiptGet({
        params: { id: 'reg-outros-1' },
        locals: buildLocals('ath-outros'),
        url: new URL('http://localhost:4321/api/registrations/reg-outros-1/receipt'),
      } as any);

      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/pdf');
    });
  });

  describe('3. Renderização SSR de Componentes, Rótulos "Grátis" e Refresh do Admin', () => {
    it('formata R$ 0,00 como "Grátis" e gera payload de compartilhamento/embed completo', () => {
      expect(formatPriceOrFree(0)).toBe('Grátis');
      expect(formatPriceOrFree('0.00')).toBe('Grátis');

      const share = buildEventSharePayload({
        baseUrl: 'https://nossainscricao.com.br',
        slug: 'treinao-de-natal-canela-verde',
        title: 'Treinão de Natal Canela Verde',
        eventId: '12345678-abcd-ef00',
      });

      expect(share.eventCode).toBe('TREINAO-DE-NATAL-CANELA-VERDE');
      expect(share.embedIframeCode).toContain('/embed/eventos/treinao-de-natal-canela-verde');
    });

    it('renderiza EventShareModal e RegistrationForm com regulamento sem erros em SSR', () => {
      const shareHtml = renderToStaticMarkup(
        React.createElement(EventShareModal, {
          baseUrl: 'https://nossainscricao.com.br',
          slug: 'treinao-natal',
          title: 'Treinão de Natal',
          eventId: 'evt-12345678',
        }),
      );
      expect(shareHtml).toContain('Compartilhar Evento');

      const regHtml = renderToStaticMarkup(
        React.createElement(RegistrationForm, {
          eventId: 'evt-12345678',
          eventTitle: 'Treinão de Natal',
          eventDate: new Date(Date.now() + 10 * 86_400_000).toISOString(),
          categories: [
            {
              id: 'cat-1',
              name: 'Geral Misto',
              gender: 'MISTO',
              availableSlots: 50,
              batches: [
                {
                  id: 'bat-1',
                  name: '1º Lote',
                  price: '0',
                  active: true,
                  type: 'QUANTITY',
                  maxQuantity: 50,
                  soldQuantity: 0,
                },
              ],
            },
          ],
          batches: [],
          contractText: '# Regulamento Oficial\nTermos de participação.',
        }),
      );
      expect(regHtml).toContain('Treinão de Natal');
    });

    it('garante que CyberDialog limpa timers concorrentes e dashboard.astro remove linhas aprovadas sem cache', () => {
      const cyberDialogSource = fs.readFileSync(
        path.resolve(__dirname, '../components/CyberDialog.astro'),
        'utf8',
      );
      expect(cyberDialogSource).toContain('_cyberDialogHideTimer');
      expect(cyberDialogSource).toContain('clearTimeout(window._cyberDialogHideTimer)');

      const dashboardSource = fs.readFileSync(
        path.resolve(__dirname, '../pages/admin/dashboard.astro'),
        'utf8',
      );
      expect(dashboardSource).toContain("Cache-Control', 'private, no-store, must-revalidate'");
      expect(dashboardSource).toContain('removeOrganizerRowFromDom(requestId)');
      expect(dashboardSource).toContain('data-organizer-row={req.id}');
    });
  });
});
