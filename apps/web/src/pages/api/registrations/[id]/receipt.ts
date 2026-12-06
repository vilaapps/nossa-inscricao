import type { APIRoute } from 'astro';
import { renderReceiptPdf, generateReceiptCode } from '@syncflow/shared';
import { prisma } from '../../../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  hasTenantAccess,
  jsonResponse,
} from '../../../../lib/server/auth-guard';

export const GET: APIRoute = async ({ params, locals, url }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Não autorizado.' }, 401);
  }

  const { id } = params;
  if (!id) {
    return jsonResponse({ message: 'ID da inscrição não fornecido.' }, 400);
  }

  try {
    const registration = await prisma.registration.findUnique({
      where: { id },
      include: {
        event: true,
        category: true,
        batch: true,
        user: true,
      },
    });

    if (!registration || registration.deletedAt) {
      return jsonResponse({ message: 'Inscrição não encontrada.' }, 404);
    }

    // Bloqueia IDOR Cross-Tenant: apenas o próprio atleta, ADMIN ou ORGANIZER do MESMO tenant
    const isOwner = registration.userId === user.id;
    const isAuthorizedStaff = hasTenantAccess(user, registration.tenantId);

    if (!isOwner && !isAuthorizedStaff) {
      return jsonResponse({ message: 'Acesso negado.' }, 403);
    }

    if (registration.status !== 'CONFIRMED') {
      return jsonResponse(
        {
          message:
            'Comprovante disponível apenas para inscrições confirmadas.',
        },
        400,
      );
    }

    let receiptCode = registration.receiptCode;
    if (!receiptCode) {
      receiptCode = generateReceiptCode();
      await prisma.registration.update({
        where: { id: registration.id },
        data: { receiptCode },
      });
    }

    const metadata = (registration.metadata as any) || {};
    const rawShirtSize =
      metadata.shirtSize || metadata.complementaryData?.shirtSize || null;
    const athleteCpf =
      (registration.user as any)?.cpf ||
      metadata.cpf ||
      metadata.complementaryData?.cpf ||
      '';

    const origin = url.origin || 'https://nossainscricao.com.br';
    const pdfBuffer = await renderReceiptPdf({
      receiptCode,
      eventName: registration.event.title,
      eventDate: registration.event.date,
      eventLocation: registration.event.location,
      athleteName: registration.user?.name || 'Participante',
      athleteCpf,
      athleteBirthDate: registration.athleteBirthDate,
      athleteGender: registration.athleteGender,
      categoryName: registration.category?.name || 'Geral',
      batchName: registration.batch?.name || 'Lote Oficial',
      shirtSize: registration.event.hasKit ? rawShirtSize : null,
      amountPaid: Number(registration.amountPaid || 0),
      verificationUrl: `${origin}/verificar/${receiptCode}`,
      issuedAt: new Date(),
    });

    return new Response(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="comprovante-${receiptCode}.pdf"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('Erro ao gerar comprovante PDF na rota Astro:', error);
    return jsonResponse({ message: 'Erro ao gerar comprovante.' }, 500);
  }
};
