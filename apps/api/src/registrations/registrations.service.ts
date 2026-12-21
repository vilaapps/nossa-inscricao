import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  UnprocessableEntityException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  QueueName,
  RegistrationJobData,
  canTenantPublishPaidEvent,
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

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface IdempotencyRedisClient {
  set: (
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
    flag?: 'NX',
  ) => Promise<string | null>;
  get: (key: string) => Promise<string | null>;
  del: (key: string) => Promise<number>;
}

const EVENT_READ_CACHE_TTL_MS = 5_000;
const USER_READ_CACHE_TTL_MS = 60_000;
const MAX_CACHE_SIZE = 2_000;
const IDEMPOTENCY_LOCK_TTL_SEC = 300;
const IDEMPOTENCY_RESULT_TTL_SEC = 600;

@Injectable()
export class RegistrationsService {
  private clerkClient = createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY || '',
  });

  // Cache curto de leitura em memória (worker sempre revalida sob FOR UPDATE)
  private readonly userCache = new Map<string, CacheEntry<any>>();
  private readonly eventCache = new Map<string, CacheEntry<any>>();
  private readonly categoryCache = new Map<string, CacheEntry<any>>();
  private readonly batchesCache = new Map<string, CacheEntry<any[]>>();
  // Coalescência single-flight para evitar cache stampede em aberturas de vendas
  private readonly inFlightReads = new Map<string, Promise<unknown>>();

  constructor(
    @InjectQueue(QueueName.REGISTRATION)
    private readonly registrationQueue: Queue,
    private readonly prisma: PrismaService,
    private readonly asaasTokenizer: AsaasTokenizerService,
  ) {}

  private isReadCacheEnabled(): boolean {
    return (
      process.env.NODE_ENV !== 'test' ||
      process.env.ENABLE_READ_CACHE_IN_TEST === 'true'
    );
  }

  private getFromCache<T>(
    map: Map<string, CacheEntry<T>>,
    key: string,
  ): T | undefined {
    if (!this.isReadCacheEnabled()) {
      return undefined;
    }
    const entry = map.get(key);
    if (!entry || Date.now() >= entry.expiresAt) {
      map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  private setInCache<T>(
    map: Map<string, CacheEntry<T>>,
    key: string,
    value: T,
    ttlMs: number,
  ): void {
    if (!this.isReadCacheEnabled()) {
      return;
    }
    if (map.size >= MAX_CACHE_SIZE) {
      map.clear();
    }
    map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  private async getRedisClient(): Promise<IdempotencyRedisClient | null> {
    const queueWithClient = this.registrationQueue as unknown as {
      client?: Promise<IdempotencyRedisClient>;
    };
    if (!queueWithClient || !queueWithClient.client) {
      return null;
    }
    return await queueWithClient.client;
  }

  private async withSingleFlight<T>(
    flightKey: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    if (!this.isReadCacheEnabled()) {
      return loader();
    }
    const existing = this.inFlightReads.get(flightKey) as
      | Promise<T>
      | undefined;
    if (existing) {
      return existing;
    }
    const promise = loader().finally(() => {
      this.inFlightReads.delete(flightKey);
    });
    this.inFlightReads.set(flightKey, promise);
    return promise;
  }

  private async loadUser(userId: string) {
    const cached = this.getFromCache(this.userCache, userId);
    if (cached) {
      return cached;
    }
    return this.withSingleFlight(`user:${userId}`, async () => {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (user) {
        this.setInCache(this.userCache, userId, user, USER_READ_CACHE_TTL_MS);
      }
      return user;
    });
  }

  private async loadEvent(eventId: string) {
    const cached = this.getFromCache(this.eventCache, eventId);
    if (cached) {
      return cached;
    }
    return this.withSingleFlight(`event:${eventId}`, async () => {
      const event = await this.prisma.event.findUnique({
        where: { id: eventId },
        include: { tenant: true },
      });
      if (event) {
        this.setInCache(
          this.eventCache,
          eventId,
          event,
          EVENT_READ_CACHE_TTL_MS,
        );
      }
      return event;
    });
  }

  private async loadCategory(eventId: string, categoryId: string) {
    const key = `${eventId}:${categoryId}`;
    const cached = this.getFromCache(this.categoryCache, key);
    if (cached) {
      return cached;
    }
    return this.withSingleFlight(`cat:${key}`, async () => {
      const category = await this.prisma.category.findFirst({
        where: { id: categoryId, eventId },
      });
      if (category) {
        this.setInCache(
          this.categoryCache,
          key,
          category,
          EVENT_READ_CACHE_TTL_MS,
        );
      }
      return category;
    });
  }

  private async loadBatches(eventId: string, categoryId: string) {
    const key = `${eventId}:${categoryId}`;
    const cached = this.getFromCache(this.batchesCache, key);
    if (cached) {
      return cached;
    }
    return this.withSingleFlight(`batches:${key}`, async () => {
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

      if (categoryBatches.length > 0) {
        this.setInCache(
          this.batchesCache,
          key,
          categoryBatches,
          EVENT_READ_CACHE_TTL_MS,
        );
      }
      return categoryBatches;
    });
  }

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
      delete safePayment.splitWalletId;
      delete safePayment.asaasSplitId;
      cloned.payment = safePayment;
    }

    return cloned;
  }

  async create(
    userId: string,
    dto: CreateRegistrationDto,
    remoteIp?: string,
    idempotencyKey?: string,
  ) {
    // 0. Controle de idempotência via Redis (evita inscrição/PIX duplicado em retries pós-timeout)
    const cleanIdempotencyKey = idempotencyKey?.trim();
    const redis = cleanIdempotencyKey ? await this.getRedisClient() : null;
    const redisKey =
      cleanIdempotencyKey && redis
        ? `idempotency:reg:${userId}:${cleanIdempotencyKey}`
        : null;

    if (redisKey && redis) {
      const acquired = await redis.set(
        redisKey,
        'IN_PROGRESS',
        'EX',
        IDEMPOTENCY_LOCK_TTL_SEC,
        'NX',
      );
      if (!acquired) {
        const existing = await redis.get(redisKey);
        if (existing && existing !== 'IN_PROGRESS') {
          return this.findOne(existing, { id: userId });
        }
        throw new ConflictException(
          'Esta inscrição já está sendo processada. Aguarde um instante.',
        );
      }
    }

    let persistedRegistrationId: string | null = null;

    try {
      const {
        eventId,
        categoryId,
        couponCode,
        complementaryData,
        athleteBirthDate,
        athleteGender,
        shirtSize,
      } = dto;

      // 1. Carrega usuário, evento e categoria em paralelo (ou via cache curto)
      const [existingUser, event, category] = await Promise.all([
        this.loadUser(userId),
        this.loadEvent(eventId),
        this.loadCategory(eventId, categoryId),
      ]);

      let user = existingUser;

      // Garante que o usuário local existe sincronizando com o Clerk (Fail-Closed em produção)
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
          this.setInCache(this.userCache, userId, user, USER_READ_CACHE_TTL_MS);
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

      // 2. Valida evento (excluindo registros soft-deleted), status, datas e capacidade
      if (!event || event.deletedAt) {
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
      const categoryBatches = await this.loadBatches(eventId, categoryId);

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

      // 6.5. Guarda Fail-Closed: evento pago de parceiro exige subconta/wallet Asaas APPROVED
      if (
        Number(activeBatch.price) > 0 &&
        !canTenantPublishPaidEvent(event.tenant)
      ) {
        throw new UnprocessableEntityException(
          'Inscrições pagas temporariamente indisponíveis: a conta de recebimento da organização não está ativa.',
        );
      }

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

      persistedRegistrationId = registration.id;

      if (redisKey && redis) {
        await redis.set(
          redisKey,
          registration.id,
          'EX',
          IDEMPOTENCY_RESULT_TTL_SEC,
        );
      }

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
    } catch (error) {
      if (redisKey && redis && !persistedRegistrationId) {
        await redis.del(redisKey);
      }
      throw error;
    }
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
      const isOwner = registration.userId === requester.id;

      // Evita query extra de User quando o solicitante já é o próprio dono (99% do polling)
      if (!isOwner) {
        const dbUser = await this.loadUser(requester.id);

        isAdmin = dbUser?.role === 'ADMIN';
        const isTenantOrganizer =
          dbUser?.role === 'ORGANIZER' &&
          Boolean(dbUser.tenantId) &&
          dbUser.tenantId === registration.tenantId;

        if (!isAdmin && !isTenantOrganizer) {
          throw new ForbiddenException('Acesso negado a esta inscrição');
        }
      }
    }

    return this.sanitizeRegistrationOutput(registration, !requester || isAdmin);
  }
}
