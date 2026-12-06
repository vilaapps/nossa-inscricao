const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'code',
  'pre',
  'hr',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]);

const SELF_CLOSING_TAGS = new Set(['br', 'hr']);

export type SafeInlineToken =
  | { type: 'text'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'code'; value: string }
  | { type: 'link'; label: string; href: string };

export type SafeMarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; tokens: SafeInlineToken[] }
  | { type: 'list'; items: SafeInlineToken[][] }
  | { type: 'blockquote'; tokens: SafeInlineToken[] }
  | { type: 'paragraph'; tokens: SafeInlineToken[] };

/**
 * Escapa caracteres especiais HTML prevenindo XSS e HTML Injection em templates.
 */
export function escapeHtml(input?: string | null): string {
  if (!input) {
    return '';
  }
  return String(input).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Valida URLs de links externos permitindo exclusivamente esquemas seguros (https, http, mailto).
 */
export function sanitizeLinkUrl(rawUrl?: string | null): string | null {
  if (!rawUrl) {
    return null;
  }

  // Remove caracteres de controle e espaços usados para ofuscar protocolos perigosos (javascript:)
  const decoded = Array.from(rawUrl)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code > 0x20 && code !== 0x7f;
    })
    .join('');

  if (!decoded) {
    return null;
  }

  try {
    const parsed = new URL(decoded);
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Sanitiza um fragmento HTML (ex: saída do marked.parse) aplicando allowlist estrita de tags
 * e removendo scripts, iframes, SVGs, event handlers (on*=) e links com protocolos perigosos.
 */
export function sanitizeHtmlFragment(dirtyHtml?: string | null): string {
  if (!dirtyHtml) {
    return '';
  }

  // 1. Remove blocos completos cujo conteúdo interno nunca deve ser exibido
  let cleaned = dirtyHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|svg|math|form|textarea|head|meta|link|base)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|svg|math|form|input|button|select|meta|link|base)\b[^>]*\/?>/gi, '');

  // 2. Processa todas as demais tags aplicando allowlist estrita e descartando atributos arbitrários
  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (_full, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    const isClosing = _full.startsWith('</');

    if (!ALLOWED_TAGS.has(tag)) {
      return '';
    }

    if (isClosing) {
      return SELF_CLOSING_TAGS.has(tag) ? '' : `</${tag}>`;
    }

    if (SELF_CLOSING_TAGS.has(tag)) {
      return `<${tag} />`;
    }

    if (tag === 'a') {
      const hrefMatch = rawAttrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3]) : '';
      const safeHref = sanitizeLinkUrl(rawHref);
      if (!safeHref) {
        return '<a>';
      }
      return `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">`;
    }

    return `<${tag}>`;
  });

  return cleaned.trim();
}

/**
 * Faz o parse de tokens inline seguros de Markdown sem permitir HTML arbitrário.
 */
export function parseSafeInlineTokens(line: string): SafeInlineToken[] {
  const tokens: SafeInlineToken[] = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*|\[([^\]]+)\]\(([^)]+)\))/g;
  let lastIndex = 0;

  for (const match of line.matchAll(pattern)) {
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      tokens.push({ type: 'text', value: line.slice(lastIndex, matchIndex) });
    }

    if (match[2] !== undefined) {
      tokens.push({ type: 'bold', value: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ type: 'code', value: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ type: 'italic', value: match[4] });
    } else {
      const safeHref = sanitizeLinkUrl(match[6]);
      if (safeHref) {
        tokens.push({ type: 'link', label: match[5], href: safeHref });
      } else {
        tokens.push({ type: 'text', value: match[5] });
      }
    }

    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex < line.length) {
    tokens.push({ type: 'text', value: line.slice(lastIndex) });
  }

  return tokens.length > 0 ? tokens : [{ type: 'text', value: line }];
}

/**
 * Converte texto Markdown em blocos estruturados seguros para renderização direta em JSX/React
 * sem necessidade de injeção bruta de HTML no DOM.
 */
export function parseSafeMarkdownBlocks(markdown?: string | null): SafeMarkdownBlock[] {
  if (!markdown || !markdown.trim()) {
    return [];
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: SafeMarkdownBlock[] = [];
  let listItems: SafeInlineToken[][] = [];

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ type: 'list', items: listItems });
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    const listMatch = trimmed.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    if (listMatch) {
      listItems.push(parseSafeInlineTokens(listMatch[1]));
      continue;
    }

    flushList();

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({
        type: 'heading',
        level,
        tokens: parseSafeInlineTokens(headingMatch[2]),
      });
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s*(.+)$/);
    if (quoteMatch) {
      blocks.push({
        type: 'blockquote',
        tokens: parseSafeInlineTokens(quoteMatch[1]),
      });
      continue;
    }

    blocks.push({
      type: 'paragraph',
      tokens: parseSafeInlineTokens(trimmed),
    });
  }

  flushList();
  return blocks;
}
