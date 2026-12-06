import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  UnprocessableEntityException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  QueueName,
  RegistrationJobData,
  checkCategoryEligibility,
  getCategoryBatchStatus,
} from '@syncflow/shared';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { CreateRegistrationDto } from './dto/create-registration.dto';
import {
  AsaasTokenizerService,
  TokenizedCardResult,
} from './asaas-tokenizer.service';
import { createClerkClient } from '@clerk/backend';

@Injectable()
export class RegistrationsService {
  private clerkClient = createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY || '',
  });

  constructor(
    @InjectQueue(QueueName.REGISTRATION)
    private readonly registrationQueue: Queue,
    private readonly prisma: PrismaService,
    private readonly asaasTokenizer: AsaasTokenizerService,
  ) {}

  private sanitizeRegistrationOutput(
    registration: any,
    includeGatewayInternal: boolean = false,
  ) {
    const cloned = { ...registration };
    if (cloned.metadata && typeof cloned.metadata === 'object') {
      const safeMeta = { ...(cloned.metadata as Record<string, unknown>) };
      delete safeMeta.cardDetails;
      delete safeMeta.creditCardToken;
      delete safeMeta.asaasCustomerId;
      cloned.metadata = safeMeta;
    }

    if (
      cloned.payment &&
      typeof cloned.payment === 'object' &&
      !includeGatewayInternal
    ) {
      const safePayment = { ...(cloned.payment as Record<string, unknown>) };
      delete safePayment.gatewayPaymentId;
      cloned.payment = safePayment;
    }

    return cloned;
  }

  async create(userId: string, dto: CreateRegistrationDto, remoteIp?: string) {
    const {
      eventId,
      categoryId,
      couponCode,
      complementaryData,
      athleteBirthDate,
      athleteGender,
      shirtSize,
    } = dto;

    // 1. Garante que o usuário local existe sincronizando com o Clerk (Fail-Closed em produção)
    let user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      try {
        const clerkUser = await this.clerkClient.users.getUser(userId);
        const email = clerkUser.emailAddresses[0]?.emailAddress;
        if (!email) {
          throw new Error('User email not found in Clerk');
        }
        const name =
          `${clerkUser.firstName || ''} ${clerkUser.lastName || ''}`.trim() ||
          null;

        user = await this.prisma.user.create({
          data: {
            id: userId,
            email,
            name,
            role: 'PARTICIPANT',
          },
        });
      } catch {
        if (process.env.NODE_ENV === 'test') {
          user = await this.prisma.user.create({
            data: {
              id: userId,
              email: `${userId}@temp-syncflow.com`,
              name: 'Participante Temporário',
              role: 'PARTICIPANT',
            },
          });
        } else {
          throw new ServiceUnavailableException(
            'Não foi possível validar o cadastro do usuário autenticado. Tente novamente.',
          );
        }
      }
    }

    // 2. Busca o evento (excluindo registros soft-deleted) e valida status, datas e capacidade
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
    });

    if (!event || (event as any).deletedAt) {
      throw new NotFoundException(`Event with ID ${eventId} not found`);
    }

    if (event.status !== 'PUBLISHED') {
      throw new BadRequestException(
        'Este evento não está aberto para inscrições',
      );
    }

    const now = new Date();

    if (
      event.registrationOpensAt &&
      now < new Date(event.registrationOpensAt)
    ) {
      throw new BadRequestException(
        'As inscrições para este evento ainda não foram abertas',
      );
    }

    if (now > new Date(event.date)) {
      throw new BadRequestException('Este evento já foi realizado');
    }

    if (event.availableSlots <= 0) {
      throw new BadRequestException('Vagas esgotadas para este evento');
    }

    // 3. Validação do Kit do Evento
    if (!event.hasKit && shirtSize) {
      throw new BadRequestException('Este evento não possui kit ou camiseta');
    }

    if (event.hasKit) {
      if (!shirtSize) {
        throw new BadRequestException(
          'Tamanho de camiseta é obrigatório para este evento',
        );
      }
      const validSizes = event.kitSizes || [];
      if (!validSizes.includes(shirtSize)) {
        throw new BadRequestException(
          `Tamanho de camiseta inválido. Opções disponíveis: ${validSizes.join(', ')}`,
        );
      }
    }

    // 4. Validação da Categoria no Evento
    const category = await this.prisma.category.findFirst({
      where: { id: categoryId, eventId },
    });

    if (!category) {
      throw new BadRequestException(
        'Categoria não encontrada para este evento',
      );
    }

    if (category.availableSlots <= 0) {
      throw new BadRequestException('Vagas esgotadas para esta categoria');
    }

    // 5. Validação de Elegibilidade do Atleta (Idade e Gênero)
    const eligibility = checkCategoryEligibility(
      category,
      { birthDate: athleteBirthDate, gender: athleteGender },
      event.date,
    );

    if (!eligibility.eligible) {
      throw new UnprocessableEntityException(
        eligibility.message || 'Atleta não atende aos critérios da categoria',
      );
    }

    // 6. Resolução e Validação do Lote Ativo no Servidor
    let categoryBatches = await this.prisma.batch.findMany({
      where: { categoryId, active: true },
      orderBy: { position: 'asc' },
    });

    if (categoryBatches.length === 0) {
      categoryBatches = await this.prisma.batch.findMany({
        where: { eventId, active: true },
        orderBy: { position: 'asc' },
      });
    }

    const batchStatus = getCategoryBatchStatus(
      categoryBatches as any,
      event.registrationOpensAt,
      now,
    );

    if (batchStatus.status === 'NOT_STARTED') {
      throw new BadRequestException(
        'O lote de inscrições para esta categoria ainda não abriu',
      );
    }

    if (batchStatus.status === 'CLOSED' || !batchStatus.activeBatch) {
      throw new BadRequestException(
        'Inscrições encerradas ou nenhum lote aberto para esta categoria',
      );
    }

    const activeBatch = batchStatus.activeBatch;
    const resolvedBatchId = activeBatch.id;

    // 7. Tokenização PCI-DSS em memória para Cartão de Crédito (Zero PAN/CVV no Postgres e no Redis)
    const selectedMethod = dto.paymentMethod || 'PIX';
    let tokenizedCard: TokenizedCardResult | null = null;

    if (selectedMethod === 'CREDIT_CARD' && Number(activeBatch.price) > 0) {
      if (!dto.cardDetails) {
        throw new BadRequestException(
          'Os dados do cartão de crédito são obrigatórios para este método de pagamento.',
        );
      }

      const rawCpf = String((complementaryData as any)?.cpf || '');
      const rawPhone = String((complementaryData as any)?.phone || '');

      tokenizedCard = await this.asaasTokenizer.tokenizeCardInMemory({
        customerName: user.name || dto.cardDetails.holderName,
        customerEmail: user.email,
        customerCpf: rawCpf,
        remoteIp,
        phone: rawPhone,
        cardDetails: dto.cardDetails,
      });
    }

    // 8. Cria o registro de inscrição como QUEUED sem armazenar número de cartão ou CVV
    const safeMetadata: Record<string, unknown> = {
      ...(complementaryData || {}),
      shirtSize: shirtSize || null,
      paymentMethod: selectedMethod,
    };

    if (tokenizedCard) {
      safeMetadata.asaasCustomerId = tokenizedCard.asaasCustomerId;
      safeMetadata.creditCardToken = tokenizedCard.creditCardToken;
      safeMetadata.creditCardBrand = tokenizedCard.creditCardBrand;
      safeMetadata.creditCardLast4 = tokenizedCard.creditCardLast4;
    }

    const registration = await this.prisma.registration.create({
      data: {
        eventId,
        categoryId,
        batchId: resolvedBatchId,
        userId,
        tenantId: event.tenantId,
        status: 'QUEUED',
        paymentStatus: 'PENDING',
        amountPaid: 0,
        athleteBirthDate: new Date(athleteBirthDate),
        athleteGender,
        metadata: safeMetadata as any,
      },
    });

    // 9. Enfileira o job de processamento lógico no BullMQ
    const jobData: RegistrationJobData = {
      registrationId: registration.id,
      userId,
      eventId,
      categoryId,
      batchId: resolvedBatchId,
      tenantId: event.tenantId,
      couponCode,
      complementaryData,
    };

    await this.registrationQueue.add('process-registration', jobData, {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
    });

    return this.sanitizeRegistrationOutput(registration, false);
  }

  // Busca detalhes de uma inscrição e seu pagamento com validação de ownership/tenant/role e ocultação de dados internos
  async findOne(id: string, requester?: { id: string; role?: string }) {
    const registration = await this.prisma.registration.findUnique({
      where: { id },
      include: {
        payment: true,
        event: {
          select: {
            title: true,
            date: true,
          },
        },
      },
    });

    if (!registration || (registration as any).deletedAt) {
      throw new NotFoundException(`Registration with ID ${id} not found`);
    }

    let isAdmin = false;
    if (requester) {
      const dbUser = await this.prisma.user.findUnique({
        where: { id: requester.id },
      });

      isAdmin = dbUser?.role === 'ADMIN';
      const isTenantOrganizer =
        dbUser?.role === 'ORGANIZER' &&
        Boolean(dbUser.tenantId) &&
        dbUser.tenantId === registration.tenantId;
      const isOwner = registration.userId === requester.id;

      if (!isAdmin && !isTenantOrganizer && !isOwner) {
        throw new ForbiddenException('Acesso negado a esta inscrição');
      }
    }

    return this.sanitizeRegistrationOutput(registration, !requester || isAdmin);
  }
}
