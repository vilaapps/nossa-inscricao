import type { APIRoute } from 'astro';
import {
  validateEventPayload,
  normalizeEventPayload,
  validateBatchPlan,
  sanitizeGoogleMapsEmbedUrl,
  sanitizeYouTubeEmbedUrl,
  sanitizeStorageAssetUrl,
} from '@syncflow/shared';
import { prisma } from '../../lib/server/prisma';
import {
  getOrSyncAuthenticatedUser,
  jsonResponse,
} from '../../lib/server/auth-guard';

export const POST: APIRoute = async ({ request, locals }) => {
  const user = await getOrSyncAuthenticatedUser(locals);

  if (!user) {
    return jsonResponse({ message: 'Usuário não autenticado.' }, 401);
  }

  if (user.role !== 'ORGANIZER' && user.role !== 'ADMIN') {
    return jsonResponse(
      { message: 'Acesso negado. Apenas organizadores aprovados podem criar eventos.' },
      403,
    );
  }

  const isAdmin = user.role === 'ADMIN';
  const tenantId = user.tenantId || (isAdmin ? 'tenant-platform' : null);

  if (!tenantId) {
    return jsonResponse(
      { message: 'Sua conta de organizador não possui uma organização vinculada.' },
      403,
    );
  }

  try {
    const body = await request.json();
    const {
      title,
      description,
      date,
      availableSlots,
      eventType,
      location,
      locationUrl,
      bannerUrl,
      logoUrl,
      trailerUrl,
      categories,
      batches,
      contractText,
      contractPdf,
      hasKit,
      kitSizes,
      adminFeeRate,
      registrationOpensAt,
    } = body || {};

    // Regra de Negócio (#11): Override de taxa administrativa é exclusivo para ADMIN
    if (
      !isAdmin &&
      adminFeeRate !== undefined &&
      adminFeeRate !== null &&
      String(adminFeeRate).trim() !== ''
    ) {
      return jsonResponse(
        {
          message:
            'Apenas administradores da plataforma podem alterar ou isentar a taxa administrativa.',
        },
        403,
      );
    }

    const effectiveAdminFeeInput = isAdmin ? adminFeeRate : null;

    const validation = validateEventPayload({
      name: title,
      date,
      registrationOpensAt,
      hasKit,
      kitSizes,
      adminFeeRate: effectiveAdminFeeInput,
    });

    if (!validation.valid) {
      return jsonResponse({ message: validation.errors.join(' ') }, 400);
    }

    const normalized = normalizeEventPayload({
      description,
      hasKit,
      kitSizes,
      adminFeeRate: effectiveAdminFeeInput,
    });

    if (!title || !date || !availableSlots) {
      return jsonResponse(
        { message: 'Título, data e limite de vagas são obrigatórios.' },
        400,
      );
    }

    if (!categories || !Array.isArray(categories) || categories.length === 0) {
      return jsonResponse(
        { message: 'O evento precisa ter pelo menos uma categoria cadastrada.' },
        400,
      );
    }

    const totalCategorySlots = categories.reduce(
      (sum: number, cat: any) =>
        sum + Number(cat.slots || cat.totalSlots || 0),
      0,
    );
    if (totalCategorySlots > Number(availableSlots)) {
      return jsonResponse(
        {
          message: `A soma das vagas das categorias (${totalCategorySlots}) não pode ultrapassar o limite geral do evento (${availableSlots}).`,
        },
        400,
      );
    }

    for (const cat of categories) {
      const catBatches =
        cat.batches && cat.batches.length > 0 ? cat.batches : batches;
      if (!catBatches || catBatches.length === 0) {
        return jsonResponse(
          {
            message: `A categoria "${cat.name}" precisa ter pelo menos um lote ativo de inscrição.`,
          },
          400,
        );
      }

      const categoryTotalSlots = Number(
        cat.slots || cat.totalSlots || availableSlots,
      );
      const batchPlanResult = validateBatchPlan(
        catBatches.map((b: any, index: number) => ({
          name: b.name,
          type: b.type || 'DATE',
          position: b.position !== undefined ? Number(b.position) : index + 1,
          price: Number(b.price || 0),
          startDate: b.startDate,
          endDate: b.endDate,
          maxQuantity:
            b.maxQuantity !== undefined &&
            b.maxQuantity !== null &&
            b.maxQuantity !== ''
              ? Number(b.maxQuantity)
              : null,
        })),
        {
          name: cat.name,
          totalSlots: categoryTotalSlots,
        },
        {
          date,
          registrationOpensAt,
        },
      );

      if (!batchPlanResult.valid) {
        return jsonResponse(
          {
            message: `Categoria "${cat.name}": ${batchPlanResult.errors.join(' ')}`,
          },
          400,
        );
      }
    }

    const trustedStorageBase = process.env.PUBLIC_SUPABASE_URL || null;
    const safeBannerUrl = sanitizeStorageAssetUrl(bannerUrl, trustedStorageBase);
    const safeLogoUrl = sanitizeStorageAssetUrl(logoUrl, trustedStorageBase);
    const safeContractPdf = sanitizeStorageAssetUrl(
      contractPdf,
      trustedStorageBase,
    );

    if (contractPdf && !safeContractPdf) {
      return jsonResponse(
        { message: 'URL do arquivo PDF de regulamento inválida ou não confiável.' },
        400,
      );
    }

    const slug = String(title)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '');

    const existingEvent = await prisma.event.findUnique({
      where: { slug },
    });

    if (existingEvent) {
      return jsonResponse(
        {
          message:
            'Já existe um evento cadastrado com esse título ou slug semelhante.',
        },
        400,
      );
    }

    const newEvent = await prisma.$transaction(async (tx) => {
      const createdEvent = await tx.event.create({
        data: {
          title: String(title).trim(),
          slug,
          description: normalized.description,
          date: new Date(date),
          registrationOpensAt: registrationOpensAt
            ? new Date(registrationOpensAt)
            : null,
          availableSlots: Number(availableSlots),
          eventType: eventType || 'CORRIDA',
          hasKit: normalized.hasKit,
          kitSizes: normalized.kitSizes,
          adminFeeRate: normalized.adminFeeRate,
          location: location || null,
          locationUrl: sanitizeGoogleMapsEmbedUrl(locationUrl),
          bannerUrl: safeBannerUrl,
          logoUrl: safeLogoUrl,
          trailerUrl: sanitizeYouTubeEmbedUrl(trailerUrl),
          status: 'DRAFT',
          tenantId,
          contractText: contractText || null,
          contractPdf: safeContractPdf,
        },
      });

      for (const cat of categories) {
        const catTotalSlots = Number(
          cat.slots || cat.totalSlots || availableSlots,
        );
        const createdCategory = await tx.category.create({
          data: {
            eventId: createdEvent.id,
            tenantId,
            name: cat.name,
            gender: cat.gender || 'MISTO',
            minAge: cat.minAge ? Number(cat.minAge) : null,
            maxAge: cat.maxAge ? Number(cat.maxAge) : null,
            price: 0,
            totalSlots: catTotalSlots,
            availableSlots: catTotalSlots,
          },
        });

        const catBatches =
          cat.batches && cat.batches.length > 0 ? cat.batches : batches;
        for (let i = 0; i < catBatches.length; i++) {
          const bat = catBatches[i];
          await tx.batch.create({
            data: {
              eventId: createdEvent.id,
              categoryId: createdCategory.id,
              tenantId,
              name: bat.name,
              price: bat.price.toString(),
              type: bat.type || 'DATE',
              position:
                bat.position !== undefined ? Number(bat.position) : i + 1,
              startDate: bat.startDate ? new Date(bat.startDate) : null,
              endDate: bat.endDate ? new Date(bat.endDate) : null,
              maxQuantity:
                bat.maxQuantity !== undefined &&
                bat.maxQuantity !== null &&
                bat.maxQuantity !== ''
                  ? Number(bat.maxQuantity)
                  : null,
              soldQuantity: 0,
              active: i === 0,
            },
          });
        }
      }

      return createdEvent;
    });

    return jsonResponse({ success: true, eventId: newEvent.id }, 201);
  } catch (err: any) {
    console.error('Erro na rota POST /api/eventos:', err);
    return jsonResponse(
      { message: 'Ocorreu um erro interno ao processar a criação do evento.' },
      500,
    );
  }
};
