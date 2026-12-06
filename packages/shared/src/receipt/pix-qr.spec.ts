import { describe, it, expect } from 'vitest';
import { generatePixQrDataUrl } from './pix-qr';

describe('generatePixQrDataUrl', () => {
  it('generates a valid PNG base64 data URL locally for a PIX payload', async () => {
    const dataUrl = await generatePixQrDataUrl('00020126580014BR.GOV.BCB.PIX0136123e4567');
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('throws an error when PIX payload is empty or whitespace', async () => {
    await expect(generatePixQrDataUrl('')).rejects.toThrow('PIX payload cannot be empty');
    await expect(generatePixQrDataUrl('   ')).rejects.toThrow('PIX payload cannot be empty');
  });
});
