const GOOGLE_MAPS_HOSTS = new Set([
  'www.google.com',
  'google.com',
  'maps.google.com',
  'www.google.com.br',
  'google.com.br',
  'maps.google.com.br',
]);

function extractIframeSrcOrRaw(input: string): string | null {
  const iframeMatch = input.match(/<iframe\b[^>]*\bsrc=["']([^"']+)["']/i);
  if (iframeMatch && iframeMatch[1]) {
    return iframeMatch[1].trim();
  }
  if (input.startsWith('<')) {
    return null;
  }
  return input;
}

/**
 * Sanitiza e extrai URL de embed do Google Maps com allowlist estrita de domínio HTTPS.
 * Bloqueia esquemas javascript:, data: e domínios arbitrários de phishing.
 */
export function sanitizeGoogleMapsEmbedUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  let candidate = extractIframeSrcOrRaw(trimmed);
  if (!candidate) return null;

  if (candidate.startsWith('//')) {
    candidate = `https:${candidate}`;
  } else if (candidate.startsWith('http://')) {
    candidate = `https://${candidate.slice('http://'.length)}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!GOOGLE_MAPS_HOSTS.has(host)) {
      return null;
    }

    const isMapsHost = host.startsWith('maps.');
    const isMapsPath = parsed.pathname === '/maps' || parsed.pathname.startsWith('/maps/');
    if (!isMapsHost && !isMapsPath) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Sanitiza e extrai URL de embed de vídeo permitindo exclusivamente YouTube e Vimeo Player em HTTPS.
 * Bloqueia javascript:, data: e páginas arbitrárias externas.
 */
export function sanitizeYouTubeEmbedUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  let target = extractIframeSrcOrRaw(trimmed);
  if (!target) return null;

  if (target.startsWith('//')) {
    target = `https:${target}`;
  }

  const embedMatch = target.match(/youtube(?:-nocookie)?\.com\/embed\/([a-zA-Z0-9_-]{11})/i);
  if (embedMatch && embedMatch[1]) {
    return `https://www.youtube.com/embed/${embedMatch[1]}`;
  }

  const watchMatch = target.match(/youtube(?:-nocookie)?\.com\/watch\?(?:.*&)?v=([a-zA-Z0-9_-]{11})/i);
  if (watchMatch && watchMatch[1]) {
    return `https://www.youtube.com/embed/${watchMatch[1]}`;
  }

  const shortMatch = target.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/i);
  if (shortMatch && shortMatch[1]) {
    return `https://www.youtube.com/embed/${shortMatch[1]}`;
  }

  const shortsMatch = target.match(/youtube(?:-nocookie)?\.com\/shorts\/([a-zA-Z0-9_-]{11})/i);
  if (shortsMatch && shortsMatch[1]) {
    return `https://www.youtube.com/embed/${shortsMatch[1]}`;
  }

  try {
    const parsed = new URL(target);
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'player.vimeo.com' &&
      /^\/video\/\d+$/.test(parsed.pathname)
    ) {
      return `https://player.vimeo.com${parsed.pathname}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Valida URLs de mídia/documentos (bannerUrl, logoUrl, contractPdf) permitindo apenas HTTPS
 * no domínio do Supabase Storage (ou host confiável configurado) e bloqueando arquivos .svg.
 */
export function sanitizeStorageAssetUrl(
  input: string | null | undefined,
  trustedBaseUrl?: string | null,
): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  let customTrustedHost: string | null = null;
  if (trustedBaseUrl) {
    try {
      customTrustedHost = new URL(trustedBaseUrl).hostname.toLowerCase();
    } catch {
      customTrustedHost = null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    const isSupabaseHost = host.endsWith('.supabase.co') || host.endsWith('.supabase.in');
    const isTrustedCustomHost = customTrustedHost !== null && host === customTrustedHost;

    if (!isSupabaseHost && !isTrustedCustomHost) {
      return null;
    }

    if (/\.svg$/i.test(parsed.pathname)) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}
