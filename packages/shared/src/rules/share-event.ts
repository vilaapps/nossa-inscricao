import { escapeHtml } from './html-sanitizer';

export interface EventShareInput {
  baseUrl: string;
  slug: string;
  title: string;
  eventId?: string | null;
}

export interface EventSharePayload {
  eventUrl: string;
  embedUrl: string;
  eventCode: string;
  shortId: string;
  shareCaption: string;
  whatsappUrl: string;
  facebookUrl: string;
  embedIframeCode: string;
}

/**
 * Formata um valor numérico como moeda BRL ou retorna 'Grátis' quando o valor é zero/gratuito.
 */
export function formatPriceOrFree(amount: number | string | null | undefined): string {
  const numeric = Number(amount ?? 0);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 'Grátis';
  }
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(numeric);
}

/**
 * Formata o rótulo legível de gênero para exibição na UI e comprovantes PDF.
 */
export function formatGenderLabel(gender?: string | null): string {
  if (!gender) {
    return '';
  }
  const normalized = gender.trim().toUpperCase();
  const labels: Record<string, string> = {
    MASCULINO: 'Masculino',
    MALE: 'Masculino',
    FEMININO: 'Feminino',
    FEMALE: 'Feminino',
    OUTROS: 'Outros',
    OUTRO: 'Outros',
    OTHER: 'Outros',
    MISTO: 'Misto',
    OPEN: 'Misto',
  };
  return labels[normalized] ?? gender.trim();
}

/**
 * Gera todos os links, códigos, legendas para redes sociais e snippet HTML seguro de embed.
 */
export function buildEventSharePayload(input: EventShareInput): EventSharePayload {
  const cleanBase = (input.baseUrl || 'https://nossainscricao.com.br').replace(/\/+$/, '');
  const cleanSlug = input.slug.trim();
  const encodedSlug = encodeURIComponent(cleanSlug);

  const eventUrl = `${cleanBase}/eventos/${encodedSlug}`;
  const embedUrl = `${cleanBase}/embed/eventos/${encodedSlug}`;
  const eventCode = cleanSlug.toUpperCase();
  const shortId = input.eventId ? input.eventId.trim().slice(0, 8).toUpperCase() : eventCode;

  const shareCaption = `Confira o evento "${input.title.trim()}" na Nossa Inscrição! Código: ${eventCode} — Garanta sua vaga: ${eventUrl}`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareCaption)}`;
  const facebookUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(eventUrl)}&quote=${encodeURIComponent(shareCaption)}`;
  const embedIframeCode = `<iframe src="${escapeHtml(embedUrl)}" width="100%" height="260" style="border:0;max-width:480px;overflow:hidden;" loading="lazy" title="${escapeHtml(input.title.trim())}"></iframe>`;

  return {
    eventUrl,
    embedUrl,
    eventCode,
    shortId,
    shareCaption,
    whatsappUrl,
    facebookUrl,
    embedIframeCode,
  };
}
