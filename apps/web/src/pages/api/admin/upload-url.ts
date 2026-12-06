import type { APIRoute } from 'astro';
import { supabaseAdmin, SUPABASE_BUCKET_NAME, isServiceRoleConfigured } from '../../../lib/server/supabase-admin';
import { PrismaClient } from '@prisma/client';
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

const prisma = new PrismaClient();
const ALLOWED_FOLDERS = new Set(['banners', 'logos', 'contracts', 'general']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5MB

const ALLOWED_FOLDERS = ['banners', 'logos', 'general'];
const ALLOWED_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/svg+xml',
];
// SVG removido explicitamente para prevenir Stored XSS em domínio de storage
const CONTENT_TYPE_TO_EXT: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};

export const POST: APIRoute = async ({ request, locals }) => {
  const auth = locals.auth();
  const userId = auth.userId;
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!userId) {
    return new Response(JSON.stringify({ message: 'Não autorizado.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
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
    console.error('[Upload-URL] Erro: SUPABASE_SERVICE_ROLE_KEY não configurada no ambiente.');
    return new Response(
      JSON.stringify({
        message:
          'Erro ao efetuar upload de imagens. Contate o suporte técnico.',
      }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }
    console.error('[Upload-URL] SUPABASE_SERVICE_ROLE_KEY não configurada.');
    return jsonResponse(
      { message: 'Erro ao efetuar upload de arquivos. Contate o suporte técnico.' },
      400,
    );
  }

  try {
    const body = await request.json();
    const { filename, folder = 'general', contentType } = body;
    const { filename, folder = 'general', contentType, fileSize } = body || {};

    if (!filename || typeof filename !== 'string') {
      return new Response(JSON.stringify({ message: 'Nome do arquivo inválido.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
      return jsonResponse({ message: 'Nome do arquivo inválido.' }, 400);
    }

    if (contentType && !ALLOWED_CONTENT_TYPES.includes(contentType)) {
      return new Response(
        JSON.stringify({
          message: 'Tipo de arquivo não permitido. Use JPG, PNG, WebP ou SVG.',
        }),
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
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }
          message:
            'Tipo de arquivo não permitido. Use apenas JPG, PNG, WebP ou PDF.',
        },
        400,
      );
    }

    const sanitizedFolder = ALLOWED_FOLDERS.includes(folder) ? folder : 'general';
    const fileExt = filename.split('.').pop()?.toLowerCase() || 'png';
    const cleanExt = ['jpg', 'jpeg', 'png', 'webp', 'svg'].includes(fileExt) ? fileExt : 'png';
    const rawExt = filename.split('.').pop()?.toLowerCase() || '';
    if (!allowedExts.includes(rawExt)) {
      return jsonResponse(
        { message: 'A extensão do arquivo não corresponde ao tipo informado.' },
        400,
      );
    }

    // Gerar caminho do arquivo isolado pelo ID do usuário
    const fileName = `${userId}/${sanitizedFolder}/${Date.now()}-${Math.random().toString(36).substring(2, 9)}.${cleanExt}`;
    const sanitizedFolder =
      typeof folder === 'string' && ALLOWED_FOLDERS.has(folder)
        ? folder
        : 'general';

    // Gerar a URL Assinada de Upload no Supabase com permissão temporária (ex: 60 segundos)
    const randomId = crypto.randomUUID();
    const fileName = `${user.id}/${sanitizedFolder}/${Date.now()}-${randomId}.${rawExt}`;

    const { data, error } = await supabaseAdmin.storage
      .from(SUPABASE_BUCKET_NAME)
      .createSignedUploadUrl(fileName);

    if (error || !data) {
      console.error('[Upload-URL] Falha do Supabase ao criar URL assinada:', error);
      throw new Error(error?.message || 'Falha ao criar URL de upload assinado.');
      throw new Error(
        error?.message || 'Falha ao criar URL de upload assinado.',
      );
    }

    // Obter URL pública onde a imagem estará disponível após o upload
    const { data: { publicUrl } } = supabaseAdmin.storage
    const {
      data: { publicUrl },
    } = supabaseAdmin.storage
      .from(SUPABASE_BUCKET_NAME)
      .getPublicUrl(fileName);

    return new Response(
      JSON.stringify({
        signedUrl: data.signedUrl,
        token: data.token,
        path: data.path,
        publicUrl,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
    return jsonResponse({
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path,
      publicUrl,
    });
  } catch (err: any) {
    const errorDetails = err.message || err;
    console.error('[Upload-URL] Exceção capturada:', errorDetails);
    
    console.error('[Upload-URL] Exceção capturada:', err?.message || err);
    try {
      await prisma.systemLog.create({
        data: {
          source: 'BACKEND_UPLOAD_URL',
          errorData: {
            message: err.message,
            stack: err.stack,
            raw: err
          }
        }
          errorData: { message: err?.message || 'Upload URL error' },
        },
      });
    } catch (logErr) {
      console.error('Falha ao salvar log no DB:', logErr);
    } catch {
      // Silencia falha secundária de log
    }

    return new Response(
      JSON.stringify({ message: 'Erro interno ao gerar URL de upload. Tente novamente mais tarde.' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    return jsonResponse(
      { message: 'Erro interno ao gerar URL de upload. Tente novamente.' },
      500,
    );
  }
};
