import { describe, it, expect } from 'vitest';
import {
  formatPriceOrFree,
  formatGenderLabel,
  buildEventSharePayload,
} from './share-event';

describe('share-event & formatting rules', () => {
  describe('formatPriceOrFree', () => {
    it('should return "Grátis" for zero, negative, null, undefined or NaN values', () => {
      expect(formatPriceOrFree(0)).toBe('Grátis');
      expect(formatPriceOrFree('0')).toBe('Grátis');
      expect(formatPriceOrFree('0.00')).toBe('Grátis');
      expect(formatPriceOrFree(-10)).toBe('Grátis');
      expect(formatPriceOrFree(null)).toBe('Grátis');
      expect(formatPriceOrFree(undefined)).toBe('Grátis');
      expect(formatPriceOrFree('invalid')).toBe('Grátis');
    });

    it('should format positive numeric and string prices in BRL currency', () => {
      expect(formatPriceOrFree(99.9)).toContain('99,90');
      expect(formatPriceOrFree('150.50')).toContain('150,50');
    });
  });

  describe('formatGenderLabel', () => {
    it('should map known gender codes to Portuguese display labels', () => {
      expect(formatGenderLabel('MASCULINO')).toBe('Masculino');
      expect(formatGenderLabel('male')).toBe('Masculino');
      expect(formatGenderLabel('FEMININO')).toBe('Feminino');
      expect(formatGenderLabel('FEMALE')).toBe('Feminino');
      expect(formatGenderLabel('OUTROS')).toBe('Outros');
      expect(formatGenderLabel('outro')).toBe('Outros');
      expect(formatGenderLabel('OTHER')).toBe('Outros');
      expect(formatGenderLabel('MISTO')).toBe('Misto');
      expect(formatGenderLabel('OPEN')).toBe('Misto');
    });

    it('should handle empty or custom gender strings gracefully', () => {
      expect(formatGenderLabel(null)).toBe('');
      expect(formatGenderLabel(undefined)).toBe('');
      expect(formatGenderLabel('')).toBe('');
      expect(formatGenderLabel('  Master  ')).toBe('Master');
    });
  });

  describe('buildEventSharePayload', () => {
    it('should build clean event URL, embed URL, social share links, code and escaped iframe snippet', () => {
      const payload = buildEventSharePayload({
        baseUrl: 'https://nossainscricao.com.br///',
        slug: 'treinao-de-natal-2026',
        title: 'Treinão <Natal> & Corrida',
        eventId: 'a1b2c3d4-e5f6-7890',
      });

      expect(payload.eventUrl).toBe('https://nossainscricao.com.br/eventos/treinao-de-natal-2026');
      expect(payload.embedUrl).toBe('https://nossainscricao.com.br/embed/eventos/treinao-de-natal-2026');
      expect(payload.eventCode).toBe('TREINAO-DE-NATAL-2026');
      expect(payload.shortId).toBe('A1B2C3D4');
      expect(payload.shareCaption).toContain('TREINAO-DE-NATAL-2026');
      expect(payload.whatsappUrl).toContain('https://wa.me/?text=');
      expect(payload.facebookUrl).toContain('https://www.facebook.com/sharer/sharer.php?u=');
      expect(payload.embedIframeCode).toContain('src="https://nossainscricao.com.br/embed/eventos/treinao-de-natal-2026"');
      expect(payload.embedIframeCode).toContain('title="Treinão &lt;Natal&gt; &amp; Corrida"');
    });

    it('should fallback to default baseUrl and eventCode when baseUrl or eventId are omitted', () => {
      const payload = buildEventSharePayload({
        baseUrl: '',
        slug: 'corrida-5k',
        title: 'Corrida 5K',
      });

      expect(payload.eventUrl).toBe('https://nossainscricao.com.br/eventos/corrida-5k');
      expect(payload.shortId).toBe('CORRIDA-5K');
    });
  });
});
