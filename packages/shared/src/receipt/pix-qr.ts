import QRCode from 'qrcode';

/**
 * Gera localmente uma imagem Data URL (PNG Base64) para o código PIX Copia-e-Cola,
 * eliminando vazamento de dados e risco de MITM em serviços externos de terceiros.
 */
export async function generatePixQrDataUrl(pixPayload: string): Promise<string> {
  const trimmed = (pixPayload || '').trim();
  if (!trimmed) {
    throw new Error('PIX payload cannot be empty');
  }

  return QRCode.toDataURL(trimmed, {
    width: 200,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#111827',
      light: '#ffffff',
    },
  });
}
