import { describe, it, expect } from 'vitest';
import {
  sanitizeGoogleMapsEmbedUrl,
  sanitizeYouTubeEmbedUrl,
  sanitizeStorageAssetUrl,
} from './embed-sanitizer';

describe('sanitizeGoogleMapsEmbedUrl', () => {
  it('returns null for null, undefined, empty, or whitespace', () => {
    expect(sanitizeGoogleMapsEmbedUrl(null)).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl(undefined)).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('')).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('   ')).toBeNull();
  });

  it('extracts src from full Google Maps iframe', () => {
    const iframe =
      '<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3654.105795656481!2d-46.5306236!3d-23.6721743!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x94ce426ee87e60d5%3A0xaa28815c6f15d7df!2sParque%20Central%20-%20Santo%20Andr%C3%A9!5e0!3m2!1spt-BR!2sbr!4v1792673603157!5m2!1spt-BR!2sbr" width="600" height="450"></iframe>';
    expect(sanitizeGoogleMapsEmbedUrl(iframe)).toBe(
      'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3654.105795656481!2d-46.5306236!3d-23.6721743!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x94ce426ee87e60d5%3A0xaa28815c6f15d7df!2sParque%20Central%20-%20Santo%20Andr%C3%A9!5e0!3m2!1spt-BR!2sbr!4v1792673603157!5m2!1spt-BR!2sbr',
    );
  });

  it('upgrades protocol-relative and http Google Maps URLs to https', () => {
    expect(sanitizeGoogleMapsEmbedUrl('<iframe src="//www.google.com/maps/embed?pb=123"></iframe>')).toBe(
      'https://www.google.com/maps/embed?pb=123',
    );
    expect(sanitizeGoogleMapsEmbedUrl('http://maps.google.com/?q=test')).toBe(
      'https://maps.google.com/?q=test',
    );
    expect(sanitizeGoogleMapsEmbedUrl('//maps.google.com/?q=test')).toBe(
      'https://maps.google.com/?q=test',
    );
  });

  it('rejects javascript:, data:, non-maps google paths, and arbitrary domains', () => {
    expect(sanitizeGoogleMapsEmbedUrl('<iframe src="javascript:alert(1)"></iframe>')).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('<iframe src="ftp://www.google.com/maps"></iframe>')).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('https://www.google.com/search?q=corrida')).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('https://evil-phishing.com/maps/embed')).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('<div>nao e iframe</div>')).toBeNull();
    expect(sanitizeGoogleMapsEmbedUrl('not a valid url')).toBeNull();
  });
});

describe('sanitizeYouTubeEmbedUrl', () => {
  it('returns null for null, undefined, empty, or whitespace', () => {
    expect(sanitizeYouTubeEmbedUrl(null)).toBeNull();
    expect(sanitizeYouTubeEmbedUrl(undefined)).toBeNull();
    expect(sanitizeYouTubeEmbedUrl('')).toBeNull();
    expect(sanitizeYouTubeEmbedUrl('   ')).toBeNull();
  });

  it('converts YouTube iframe, watch, youtu.be, shorts, and protocol-relative URLs', () => {
    const iframe = '<iframe src="https://www.youtube.com/embed/nwcN5YZsLdA" allowfullscreen></iframe>';
    expect(sanitizeYouTubeEmbedUrl(iframe)).toBe('https://www.youtube.com/embed/nwcN5YZsLdA');
    expect(sanitizeYouTubeEmbedUrl('https://www.youtube.com/watch?v=nwcN5YZsLdA')).toBe(
      'https://www.youtube.com/embed/nwcN5YZsLdA',
    );
    expect(sanitizeYouTubeEmbedUrl('https://www.youtube.com/watch?feature=shared&v=nwcN5YZsLdA&t=10s')).toBe(
      'https://www.youtube.com/embed/nwcN5YZsLdA',
    );
    expect(sanitizeYouTubeEmbedUrl('https://youtu.be/nwcN5YZsLdA?t=123')).toBe(
      'https://www.youtube.com/embed/nwcN5YZsLdA',
    );
    expect(sanitizeYouTubeEmbedUrl('https://www.youtube.com/shorts/nwcN5YZsLdA')).toBe(
      'https://www.youtube.com/embed/nwcN5YZsLdA',
    );
    expect(sanitizeYouTubeEmbedUrl('//www.youtube.com/watch?v=nwcN5YZsLdA')).toBe(
      'https://www.youtube.com/embed/nwcN5YZsLdA',
    );
  });

  it('allows https player.vimeo.com/video/<id> and rejects untrusted or javascript URLs', () => {
    expect(sanitizeYouTubeEmbedUrl('https://player.vimeo.com/video/12345')).toBe(
      'https://player.vimeo.com/video/12345',
    );
    expect(sanitizeYouTubeEmbedUrl('<iframe src="javascript:alert(1)"></iframe>')).toBeNull();
    expect(sanitizeYouTubeEmbedUrl('https://evil-phishing.com/embed/12345')).toBeNull();
    expect(sanitizeYouTubeEmbedUrl('<div>nao e video</div>')).toBeNull();
    expect(sanitizeYouTubeEmbedUrl('not a video')).toBeNull();
  });
});

describe('sanitizeStorageAssetUrl', () => {
  it('returns null for empty, invalid, http, svg, or untrusted URLs', () => {
    expect(sanitizeStorageAssetUrl(null)).toBeNull();
    expect(sanitizeStorageAssetUrl('   ')).toBeNull();
    expect(sanitizeStorageAssetUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeStorageAssetUrl('http://proj.supabase.co/storage/v1/object/public/events/a.png')).toBeNull();
    expect(sanitizeStorageAssetUrl('https://proj.supabase.co/storage/v1/object/public/events/xss.svg')).toBeNull();
    expect(sanitizeStorageAssetUrl('https://evil.com/regulamento.pdf')).toBeNull();
    expect(sanitizeStorageAssetUrl('not-a-url', 'invalid-base-url')).toBeNull();
  });

  it('accepts valid https Supabase storage assets and custom trusted base URLs', () => {
    const supabasePdf = 'https://xyz.supabase.co/storage/v1/object/public/events/reg.pdf';
    expect(sanitizeStorageAssetUrl(supabasePdf)).toBe(supabasePdf);

    const customAsset = 'https://cdn.nossainscricao.com.br/banners/prova.webp';
    expect(sanitizeStorageAssetUrl(customAsset, 'https://cdn.nossainscricao.com.br')).toBe(customAsset);
  });
});
