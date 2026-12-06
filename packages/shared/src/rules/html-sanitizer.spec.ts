import { describe, it, expect } from 'vitest';
import {
  escapeHtml,
  sanitizeLinkUrl,
  sanitizeHtmlFragment,
  parseSafeInlineTokens,
  parseSafeMarkdownBlocks,
} from './html-sanitizer';

describe('escapeHtml', () => {
  it('returns empty string for null, undefined, or empty input', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml('')).toBe('');
  });

  it('escapes all HTML special characters', () => {
    expect(escapeHtml('<script>alert("xss" & \'1\')</script>')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;1&#39;)&lt;/script&gt;',
    );
  });
});

describe('sanitizeLinkUrl', () => {
  it('returns null for empty, whitespace, or invalid URLs', () => {
    expect(sanitizeLinkUrl(null)).toBeNull();
    expect(sanitizeLinkUrl(undefined)).toBeNull();
    expect(sanitizeLinkUrl('   ')).toBeNull();
    expect(sanitizeLinkUrl('\n\t')).toBeNull();
    expect(sanitizeLinkUrl('not a url')).toBeNull();
  });

  it('allows https, http, and mailto protocols', () => {
    expect(sanitizeLinkUrl('https://nossainscricao.com.br/regulamento')).toBe(
      'https://nossainscricao.com.br/regulamento',
    );
    expect(sanitizeLinkUrl('http://example.com/info')).toBe('http://example.com/info');
    expect(sanitizeLinkUrl('mailto:suporte@nossainscricao.com.br')).toBe(
      'mailto:suporte@nossainscricao.com.br',
    );
  });

  it('rejects javascript, data, vbscript, and obfuscated schemes', () => {
    expect(sanitizeLinkUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeLinkUrl('java\n\tscript:alert(1)')).toBeNull();
    expect(sanitizeLinkUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeLinkUrl('vbscript:msgbox(1)')).toBeNull();
  });
});

describe('sanitizeHtmlFragment', () => {
  it('returns empty string for falsy inputs', () => {
    expect(sanitizeHtmlFragment(null)).toBe('');
    expect(sanitizeHtmlFragment(undefined)).toBe('');
    expect(sanitizeHtmlFragment('')).toBe('');
  });

  it('strips script, iframe, svg, comments, unknown tags, and event handlers', () => {
    const malicious = `
      <!-- hidden comment -->
      <h2 onclick="alert(1)">Regulamento</h2>
      <p style="color:red">Texto <strong>importante</strong><br><hr/></p>
      <img src="x" onerror="fetch('https://evil.com')" />
      <script>window.Clerk.session.getToken()</script>
      <iframe src="https://evil.com"></iframe>
      <svg onload="alert(1)"></svg>
      <input type="text" value="phish" />
      <custom-widget>conteudo</custom-widget>
      </br>
    `;
    const clean = sanitizeHtmlFragment(malicious);

    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('<img');
    expect(clean).not.toContain('<iframe');
    expect(clean).not.toContain('<svg');
    expect(clean).not.toContain('<input');
    expect(clean).not.toContain('<custom-widget');
    expect(clean).not.toContain('<!--');
    expect(clean).toContain('<h2>Regulamento</h2>');
    expect(clean).toContain('<strong>importante</strong>');
    expect(clean).toContain('<br />');
    expect(clean).toContain('<hr />');
  });

  it('preserves safe anchor links with rel="noopener noreferrer" and neutralizes unsafe hrefs', () => {
    const htmlWithSafe = `<a href="https://example.com/doc?a=1&b=2" onclick="evil()">Baixar</a>`;
    const htmlSingleQuote = `<a href='https://example.com/single'>Unico</a>`;
    const htmlUnquoted = `<a href=https://example.com/bare>Bare</a>`;
    const htmlNoHref = `<a class="btn">SemHref</a>`;
    const htmlUnsafe = `<a href="javascript:alert(document.cookie)">Clique</a>`;

    expect(sanitizeHtmlFragment(htmlWithSafe)).toBe(
      '<a href="https://example.com/doc?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Baixar</a>',
    );
    expect(sanitizeHtmlFragment(htmlSingleQuote)).toContain('href="https://example.com/single"');
    expect(sanitizeHtmlFragment(htmlUnquoted)).toContain('href="https://example.com/bare"');
    expect(sanitizeHtmlFragment(htmlNoHref)).toBe('<a>SemHref</a>');
    expect(sanitizeHtmlFragment(htmlUnsafe)).toBe('<a>Clique</a>');
  });
});

describe('parseSafeMarkdownBlocks & parseSafeInlineTokens', () => {
  it('returns empty array for empty or whitespace markdown', () => {
    expect(parseSafeMarkdownBlocks(null)).toEqual([]);
    expect(parseSafeMarkdownBlocks('   \n  ')).toEqual([]);
    expect(parseSafeInlineTokens('')).toEqual([{ type: 'text', value: '' }]);
  });

  it('parses headings, lists, blockquotes, paragraphs, and inline formatting safely', () => {
    const md = [
      '# Titulo Principal',
      '',
      '> Aviso importante com `codigo` e *italico*',
      '- Item **negrito** inicial',
      '- Link [oficial](https://nossainscricao.com.br) e [inseguro](javascript:alert(1)) fin',
      '',
      'Paragrafo simples final',
    ].join('\r\n');

    const blocks = parseSafeMarkdownBlocks(md);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toEqual({
      type: 'heading',
      level: 1,
      tokens: [{ type: 'text', value: 'Titulo Principal' }],
    });
    expect(blocks[1].type).toBe('blockquote');
    expect(blocks[2].type).toBe('list');
    if (blocks[2].type === 'list') {
      expect(blocks[2].items).toHaveLength(2);
      expect(blocks[2].items[1]).toContainEqual({
        type: 'link',
        label: 'oficial',
        href: 'https://nossainscricao.com.br/',
      });
      expect(blocks[2].items[1]).toContainEqual({
        type: 'text',
        value: 'inseguro',
      });
    }
    expect(blocks[3]).toEqual({
      type: 'paragraph',
      tokens: [{ type: 'text', value: 'Paragrafo simples final' }],
    });
  });

  it('flushes trailing list at end of markdown', () => {
    const blocks = parseSafeMarkdownBlocks('1. Primeiro item\n2. Segundo item');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe('list');
  });
});
