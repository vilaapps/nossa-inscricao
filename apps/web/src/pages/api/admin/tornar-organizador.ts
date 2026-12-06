import type { APIRoute } from 'astro';
import { prisma } from '../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  checkWebRateLimit,
  jsonResponse,
} from '../../../lib/server/auth-guard';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  const rate = checkWebRateLimit(`organizer-req:${user.id}`, 5, 600_000);
  if (!rate.allowed) {
    return jsonResponse(
      { message: 'Muitas tentativas. Aguarde alguns minutos.' },
      429,
    );
  }

  if (user.role === 'ADMIN' || user.role === 'ORGANIZER') {
    return jsonResponse(
      { message: 'Sua conta já possui perfil administrativo ou de organizador.' },
      409,
    );
  }

  try {
    const body = await request.json();
    const rawOrgName =
      typeof body?.organizationName === 'string'
        ? body.organizationName.trim()
        : '';
    const cleanCpfCnpj =
      typeof body?.cpfCnpj === 'string'
        ? body.cpfCnpj.replace(/\D/g, '')
        : '';

    if (rawOrgName.length < 3 || rawOrgName.length > 120) {
      return jsonResponse(
        { message: 'O nome da organização deve ter entre 3 e 120 caracteres.' },
        400,
      );
    }

    if (cleanCpfCnpj.length !== 11 && cleanCpfCnpj.length !== 14) {
      return jsonResponse(
        { message: 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.' },
        400,
      );
    }

    const existingRequest = await prisma.organizerRequest.findUnique({
      where: { userId: user.id },
    });

    if (existingRequest?.status === 'PENDING') {
      return jsonResponse(
        {
          message:
            'Você já possui uma solicitação de parceria aguardando análise da moderação.',
        },
        409,
      );
    }

    if (existingRequest?.status === 'APPROVED') {
      return jsonResponse(
        { message: 'Sua solicitação de parceria já foi aprovada.' },
        409,
      );
    }

    const savedRequest = await prisma.organizerRequest.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        organizationName: rawOrgName,
        cpfCnpj: cleanCpfCnpj,
        status: 'PENDING',
      },
      update: {
        organizationName: rawOrgName,
        cpfCnpj: cleanCpfCnpj,
        status: 'PENDING',
        rejectionReason: null,
        reviewedBy: null,
        reviewedAt: null,
      },
    });

    return jsonResponse(
      {
        success: true,
        status: savedRequest.status,
        requestId: savedRequest.id,
        message:
          'Solicitação enviada com sucesso! Nossa equipe analisará o cadastro antes de liberar o painel.',
      },
      201,
    );
  } catch (err) {
    console.error('[OrganizerRequest] Erro ao registrar solicitação:', err);
    return jsonResponse(
      { message: 'Erro interno ao processar solicitação de parceria.' },
      500,
    );
  }
};
