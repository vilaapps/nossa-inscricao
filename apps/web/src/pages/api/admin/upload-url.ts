import type { APIRoute } from 'astro';
import {
  supabaseAdmin,
  SUPABASE_BUCKET_NAME,
  isServiceRoleConfigured,
} from '../../../lib/server/supabase-admin';
import { prisma } from '../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  checkWebRateLimit,
  jsonResponse,
} from '../../../lib/server/auth-guard';

const ALLOWED_FOLDERS = new Set(['banners', 'logos', 'contracts', 'general']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB

// SVG removido explicitamente para prevenir Stored XSS em domínio de storage
const CONTENT_TYPE_TO_EXT: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Não autorizado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' && user.role !== 'ADMIN') {
    return jsonResponse(
      { message: 'Acesso negado. Apenas organizadores ou administradores podem enviar arquivos.' },
      403,
    );
  }

  const rate = checkWebRateLimit(`upload-url:${user.id}`, 20, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { message: 'Muitas solicitações de upload. Aguarde um instante.' },
      429,
    );
  }

  if (!isServiceRoleConfigured) {
    console.error('[Upload-URL] SUPABASE_SERVICE_ROLE_KEY não configurada.');
    return jsonResponse(
      { message: 'Erro ao efetuar upload de arquivos. Contate o suporte técnico.' },
      400,
    );
  }

  try {
    const body = await request.json();
    const { filename, folder = 'general', contentType, fileSize } = body || {};

    if (!filename || typeof filename !== 'string') {
      return jsonResponse({ message: 'Nome do arquivo inválido.' }, 400);
    }

    if (
      typeof fileSize === 'number' &&
      (fileSize <= 0 || fileSize > MAX_UPLOAD_BYTES)
    ) {
      return jsonResponse(
        { message: 'O arquivo deve ter no máximo 5MB.' },
        400,
      );
    }

    const allowedExts =
      typeof contentType === 'string'
        ? CONTENT_TYPE_TO_EXT[contentType]
        : undefined;

    if (!allowedExts) {
      return jsonResponse(
        {
          message:
            'Tipo de arquivo não permitido. Use apenas JPG, PNG, WebP ou PDF.',
        },
        400,
      );
    }

    const rawExt = filename.split('.').pop()?.toLowerCase() || '';
    if (!allowedExts.includes(rawExt)) {
      return jsonResponse(
        { message: 'A extensão do arquivo não corresponde ao tipo informado.' },
        400,
      );
    }

    const sanitizedFolder =
      typeof folder === 'string' && ALLOWED_FOLDERS.has(folder)
        ? folder
        : 'general';

    const randomId = crypto.randomUUID();
    const fileName = `${user.id}/${sanitizedFolder}/${Date.now()}-${randomId}.${rawExt}`;

    const { data, error } = await supabaseAdmin.storage
      .from(SUPABASE_BUCKET_NAME)
      .createSignedUploadUrl(fileName);

    if (error || !data) {
      throw new Error(
        error?.message || 'Falha ao criar URL de upload assinado.',
      );
    }

    const {
      data: { publicUrl },
    } = supabaseAdmin.storage
      .from(SUPABASE_BUCKET_NAME)
      .getPublicUrl(fileName);

    return jsonResponse({
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path,
      publicUrl,
    });
  } catch (err: any) {
    console.error('[Upload-URL] Exceção capturada:', err?.message || err);
    try {
      await prisma.systemLog.create({
        data: {
          source: 'BACKEND_UPLOAD_URL',
          errorData: { message: err?.message || 'Upload URL error' },
        },
      });
    } catch {
      // Silencia falha secundária de log
    }

    return jsonResponse(
      { message: 'Erro interno ao gerar URL de upload. Tente novamente.' },
      500,
    );
  }
};
