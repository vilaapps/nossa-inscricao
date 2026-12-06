const UNAMBIGUOUS_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Gera um código criptograficamente seguro (CSPRNG) para comprovante de inscrição no formato REC-XXXX-XXXX.
 * Utiliza globalThis.crypto.getRandomValues sem viés de módulo (alfabeto de 32 caracteres = 2^5).
 */
export function generateReceiptCode(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);

  let part1 = '';
  let part2 = '';

  for (let i = 0; i < 4; i++) {
    part1 += UNAMBIGUOUS_CHARS.charAt(bytes[i] & 31);
    part2 += UNAMBIGUOUS_CHARS.charAt(bytes[i + 4] & 31);
  }

  return `REC-${part1}-${part2}`;
}

/**
 * Valida se um código possui a estrutura e caracteres válidos de um comprovante.
 */
export function isValidReceiptCode(code: string): boolean {
  if (!code || typeof code !== 'string') {
    return false;
  }

  return /^REC-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(code.trim().toUpperCase());
}
