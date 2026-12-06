import type { APIRoute } from 'astro';
import {
  supabaseAdmin,
  SUPABASE_BUCKET_NAME,
} from '../../../lib/server/supabase-admin';
import {
  getOrSyncAuthenticatedUser,
  checkWebRateLimit,
  jsonResponse,
} from '../../../lib/server/auth-guard';

const ALLOWED_FOLDERS = new Set(['banners', 'logos', 'contracts', 'general']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB

function detectSafeExtensionByMagicBytes(
  bytes: Uint8Array,
  mimeType: string,
): string | null {
  if (
    mimeType === 'image/png' &&
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }

  if (
    mimeType === 'image/jpeg' &&
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'jpg';
  }

  if (
    mimeType === 'image/webp' &&
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  if (
    mimeType === 'application/pdf' &&
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return 'pdf';
  }

  return null;
}

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Não autorizado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' && user.role !== 'ADMIN') {
    return jsonResponse(
      { message: 'Acesso negado. Apenas organizadores ou administradores podem fazer upload.' },
      403,
    );
  }

  const rate = checkWebRateLimit(`upload-direct:${user.id}`, 15, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { message: 'Limite de uploads atingido. Aguarde um instante.' },
      429,
    );
  }

  try {
    const formData = await request.formData();
    const file = formData.get('file');
    const rawFolder = formData.get('folder');

    if (!(file instanceof File)) {
      return jsonResponse({ message: 'Nenhum arquivo válido enviado.' }, 400);
    }

    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      return jsonResponse(
        { message: 'O arquivo deve ter até 5MB.' },
        400,
      );
    }

    const buffer = new Uint8Array(await file.arrayBuffer());
    const verifiedExt = detectSafeExtensionByMagicBytes(buffer, file.type);

    if (!verifiedExt) {
      return jsonResponse(
        {
          message:
            'Arquivo rejeitado. Apenas imagens (JPG, PNG, WebP) ou PDF íntegros são permitidos.',
        },
        400,
      );
    }

    const sanitizedFolder =
      typeof rawFolder === 'string' && ALLOWED_FOLDERS.has(rawFolder)
        ? rawFolder
        : 'general';

    const fileName = `${user.id}/${sanitizedFolder}/${Date.now()}-${crypto.randomUUID()}.${verifiedExt}`;

    const { error } = await supabaseAdmin.storage
      .from(SUPABASE_BUCKET_NAME)
      .upload(fileName, buffer, {
        contentType: file.type,
        cacheControl: '3600',
        upsert: false,
      });

    if (error) {
      throw new Error('Falha no Supabase ao fazer upload.');
    }

    const {
      data: { publicUrl },
    } = supabaseAdmin.storage
      .from(SUPABASE_BUCKET_NAME)
      .getPublicUrl(fileName);

    return jsonResponse({ url: publicUrl });
  } catch (err: any) {
    console.error('[Upload-Direct] Exceção no upload:', err?.message || err);
    return jsonResponse(
      { message: 'Erro interno ao processar o upload do arquivo.' },
      500,
    );
  }
};
