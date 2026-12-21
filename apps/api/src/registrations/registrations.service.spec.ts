import { Test, TestingModule } from '@nestjs/testing';
import { RegistrationsService } from './registrations.service';
import { AsaasTokenizerService } from './asaas-tokenizer.service';
import { PrismaService } from '../infrastructure/prisma/prisma.service';
import { getQueueToken } from '@nestjs/bullmq';
import { QueueName } from '@syncflow/shared';
import {
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  UnprocessableEntityException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createClerkClient } from '@clerk/backend';

jest.mock('@clerk/backend', () => {
  const mockGetUser = jest.fn();
  return {
    createClerkClient: jest.fn().mockImplementation(() => {
      return {
        users: {
          getUser: mockGetUser,
        },
      };
    }),
  };
});

describe('RegistrationsService', () => {
  let service: RegistrationsService;
  let prisma: PrismaService;
  let mockQueue: { add: jest.Mock };
  let mockTokenizer: { tokenizeCardInMemory: jest.Mock };
  let mockClerkClientInstance: any;
  const originalEnv = process.env;

  const mockPrismaService = {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    event: {
      findUnique: jest.fn(),
    },
    category: {
      findFirst: jest.fn(),
    },
    batch: {
      findMany: jest.fn(),
    },
    registration: {
      create: jest.fn(),
      findUnique: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = { ...originalEnv, NODE_ENV: 'test' };

    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-id' }),
    };

    mockTokenizer = {
      tokenizeCardInMemory: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RegistrationsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: AsaasTokenizerService, useValue: mockTokenizer },
        { provide: getQueueToken(QueueName.REGISTRATION), useValue: mockQueue },
      ],
    }).compile();

    service = module.get<RegistrationsService>(RegistrationsService);
    prisma = module.get<PrismaService>(PrismaService);
    mockClerkClientInstance = (createClerkClient as jest.Mock).mock.results[0]
      .value;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('create', () => {
    const defaultEvent = {
      id: 'evt_1',
      tenantId: 'ten_1',
      tenant: {
        id: 'ten_1',
        asaasAccountStatus: 'APPROVED',
        asaasWalletId: '48548710-9baa-4ec1-a11f-9010193527c6',
      },
      status: 'PUBLISHED',
      date: new Date(Date.now() + 86400000 * 30),
      registrationOpensAt: new Date(Date.now() - 86400000 * 2),
      availableSlots: 100,
      hasKit: true,
      kitSizes: ['P', 'M', 'G', 'GG'],
    };

    const defaultCategory = {
      id: 'cat_1',
      eventId: 'evt_1',
      name: '10KM Geral',
      minAge: 18,
      maxAge: 65,
      gender: 'MISTO',
      availableSlots: 50,
    };

    const defaultBatch = {
      id: 'bat_resolved_1',
      categoryId: 'cat_1',
      name: '1º Lote',
      type: 'QUANTITY',
      position: 1,
      price: 90,
      maxQuantity: 100,
      soldQuantity: 10,
      active: true,
    };

    const validDto = {
      eventId: 'evt_1',
      categoryId: 'cat_1',
      batchId: 'bat_client_ignored',
      athleteBirthDate: '1995-05-20T00:00:00.000Z',
      athleteGender: 'MASCULINO' as const,
      shirtSize: 'M',
      couponCode: 'SALE10',
      complementaryData: { team: 'Runners' },
    };

    it('should create PIX registration resolving batch server-side without storing cardDetails', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ id: 'usr_1', email: 'u@test.com', name: 'A' });
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(defaultEvent);
      prisma.category.findFirst = jest
        .fn()
        .mockResolvedValueOnce(defaultCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValueOnce([defaultBatch]);
      prisma.registration.create = jest.fn().mockResolvedValueOnce({
        id: 'reg_1',
        metadata: { team: 'Runners', shirtSize: 'M', paymentMethod: 'PIX' },
      });

      const result = await service.create('usr_1', validDto);

      expect(prisma.registration.create).toHaveBeenCalledWith({
        data: {
          eventId: 'evt_1',
          categoryId: 'cat_1',
          batchId: 'bat_resolved_1',
          userId: 'usr_1',
          tenantId: 'ten_1',
          status: 'QUEUED',
          paymentStatus: 'PENDING',
          amountPaid: 0,
          athleteBirthDate: new Date('1995-05-20T00:00:00.000Z'),
          athleteGender: 'MASCULINO',
          metadata: {
            team: 'Runners',
            shirtSize: 'M',
            paymentMethod: 'PIX',
          },
        },
      });
      expect(mockTokenizer.tokenizeCardInMemory).not.toHaveBeenCalled();
      expect(result).toEqual({
        id: 'reg_1',
        metadata: { team: 'Runners', shirtSize: 'M', paymentMethod: 'PIX' },
      });
    });

    it('should tokenize CREDIT_CARD in memory, never store PAN/CVV in DB, and strip token from response', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValueOnce({
        id: 'usr_1',
        email: 'card@test.com',
        name: null,
      });
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(defaultEvent);
      prisma.category.findFirst = jest
        .fn()
        .mockResolvedValueOnce(defaultCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValueOnce([defaultBatch]);
      mockTokenizer.tokenizeCardInMemory.mockResolvedValueOnce({
        asaasCustomerId: 'cus_tok_1',
        creditCardToken: 'tok_asaas_secret',
        creditCardBrand: 'MASTERCARD',
        creditCardLast4: '5678',
      });
      prisma.registration.create = jest.fn().mockImplementation(({ data }) => ({
        id: 'reg_cc_1',
        ...data,
      }));

      const ccDto = {
        ...validDto,
        complementaryData: undefined,
        paymentMethod: 'CREDIT_CARD' as const,
        cardDetails: {
          holderName: 'ATLETA CARTAO',
          number: '5555444433335678',
          expiryMonth: '11',
          expiryYear: '2030',
          ccv: '999',
        },
      };

      const result = await service.create('usr_1', ccDto, '203.0.113.9');

      expect(mockTokenizer.tokenizeCardInMemory).toHaveBeenCalledTimes(1);
      const createCallArg = (prisma.registration.create as jest.Mock).mock
        .calls[0][0];
      expect(createCallArg.data.metadata.cardDetails).toBeUndefined();
      expect(JSON.stringify(createCallArg)).not.toContain('5555444433335678');
      expect(JSON.stringify(createCallArg)).not.toContain('999');
      expect(createCallArg.data.metadata.creditCardToken).toBe(
        'tok_asaas_secret',
      );
      expect(result.metadata.creditCardToken).toBeUndefined();
      expect(result.metadata.asaasCustomerId).toBeUndefined();
      expect(result.metadata.creditCardLast4).toBe('5678');
    });

    it('should throw BadRequestException if CREDIT_CARD is selected without cardDetails', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ id: 'usr_1', email: 'u@test.com', name: 'A' });
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(defaultEvent);
      prisma.category.findFirst = jest
        .fn()
        .mockResolvedValueOnce(defaultCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValueOnce([defaultBatch]);

      await expect(
        service.create('usr_1', {
          ...validDto,
          paymentMethod: 'CREDIT_CARD',
        }),
      ).rejects.toThrow(
        new BadRequestException(
          'Os dados do cartão de crédito são obrigatórios para este método de pagamento.',
        ),
      );
    });

    it('should fetch user from Clerk and save local record if user is missing', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValueOnce(null);
      mockClerkClientInstance.users.getUser.mockResolvedValueOnce({
        firstName: '',
        lastName: '',
        emailAddresses: [{ emailAddress: 'john.doe@test.com' }],
      });
      prisma.user.create = jest.fn().mockResolvedValueOnce({
        id: 'usr_2',
        email: 'john.doe@test.com',
        name: null,
      });
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(defaultEvent);
      prisma.category.findFirst = jest
        .fn()
        .mockResolvedValueOnce(defaultCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValueOnce([defaultBatch]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_2' });

      await service.create('usr_2', validDto);

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: {
          id: 'usr_2',
          email: 'john.doe@test.com',
          name: null,
          role: 'PARTICIPANT',
        },
      });
    });

    it('should create user with fallback ONLY in test mode and throw ServiceUnavailableException in production if Clerk fails', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValueOnce(null);
      mockClerkClientInstance.users.getUser.mockResolvedValueOnce({
        firstName: 'NoEmail',
        lastName: 'User',
        emailAddresses: [],
      });
      prisma.user.create = jest.fn().mockResolvedValueOnce({
        id: 'usr_3',
        email: 'usr_3@temp-syncflow.com',
      });
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(defaultEvent);
      prisma.category.findFirst = jest
        .fn()
        .mockResolvedValueOnce(defaultCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValueOnce([defaultBatch]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_3' });

      await service.create('usr_3', validDto);
      expect(prisma.user.create).toHaveBeenCalled();

      process.env.NODE_ENV = 'production';
      prisma.user.findUnique = jest.fn().mockResolvedValueOnce(null);
      mockClerkClientInstance.users.getUser.mockRejectedValueOnce(
        new Error('Clerk offline'),
      );

      await expect(service.create('usr_prod_fail', validDto)).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('should validate event status, dates, slots, kit, category, eligibility, and batch states', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue({ id: 'usr_1' });

      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(null);
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        NotFoundException,
      );

      prisma.event.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...defaultEvent, deletedAt: new Date() });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        NotFoundException,
      );

      prisma.event.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...defaultEvent, status: 'DRAFT' });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException('Este evento não está aberto para inscrições'),
      );

      prisma.event.findUnique = jest.fn().mockResolvedValueOnce({
        ...defaultEvent,
        registrationOpensAt: new Date(Date.now() + 86400000),
      });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException(
          'As inscrições para este evento ainda não foram abertas',
        ),
      );

      prisma.event.findUnique = jest.fn().mockResolvedValueOnce({
        ...defaultEvent,
        date: new Date(Date.now() - 86400000),
      });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException('Este evento já foi realizado'),
      );

      prisma.event.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...defaultEvent, availableSlots: 0 });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException('Vagas esgotadas para este evento'),
      );

      prisma.event.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...defaultEvent, hasKit: false });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException('Este evento não possui kit ou camiseta'),
      );

      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(defaultEvent);
      await expect(
        service.create('usr_1', { ...validDto, shirtSize: undefined }),
      ).rejects.toThrow(
        new BadRequestException(
          'Tamanho de camiseta é obrigatório para este evento',
        ),
      );

      prisma.event.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...defaultEvent, kitSizes: null });
      await expect(
        service.create('usr_1', { ...validDto, shirtSize: 'XXXG' }),
      ).rejects.toThrow(BadRequestException);

      prisma.event.findUnique = jest.fn().mockResolvedValue(defaultEvent);
      prisma.category.findFirst = jest.fn().mockResolvedValueOnce(null);
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException('Categoria não encontrada para este evento'),
      );

      prisma.category.findFirst = jest
        .fn()
        .mockResolvedValueOnce({ ...defaultCategory, availableSlots: 0 });
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException('Vagas esgotadas para esta categoria'),
      );

      prisma.category.findFirst = jest.fn().mockResolvedValue(defaultCategory);
      await expect(
        service.create('usr_1', {
          ...validDto,
          athleteBirthDate: '2015-01-01T00:00:00.000Z',
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      prisma.batch.findMany = jest.fn().mockResolvedValueOnce([
        {
          ...defaultBatch,
          type: 'DATE',
          startDate: new Date(Date.now() + 86400000 * 3),
          endDate: new Date(Date.now() + 86400000 * 5),
        },
      ]);
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException(
          'O lote de inscrições para esta categoria ainda não abriu',
        ),
      );

      prisma.batch.findMany = jest
        .fn()
        .mockResolvedValueOnce([{ ...defaultBatch, soldQuantity: 100 }]);
      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new BadRequestException(
          'Inscrições encerradas ou nenhum lote aberto para esta categoria',
        ),
      );

      prisma.batch.findMany = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([defaultBatch]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_fallback' });
      const fallbackRes = await service.create('usr_1', {
        ...validDto,
        shirtSize: 'M',
      });
      expect(fallbackRes).toEqual({ id: 'reg_fallback' });
    });

    it('should fail-closed with 422 on paid batch when partner tenant Asaas account is not APPROVED, while allowing free batches and tenant-platform', async () => {
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'usr_1', email: 'u@test.com', name: 'A' });
      prisma.category.findFirst = jest.fn().mockResolvedValue(defaultCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValue([defaultBatch]);

      prisma.event.findUnique = jest.fn().mockResolvedValueOnce({
        ...defaultEvent,
        tenant: {
          id: 'ten_1',
          asaasAccountStatus: 'PENDING',
          asaasWalletId: '48548710-9baa-4ec1-a11f-9010193527c6',
        },
      });

      await expect(service.create('usr_1', validDto)).rejects.toThrow(
        new UnprocessableEntityException(
          'Inscrições pagas temporariamente indisponíveis: a conta de recebimento da organização não está ativa.',
        ),
      );

      // Gratuito liberado mesmo sem subconta aprovada
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce({
        ...defaultEvent,
        tenant: {
          id: 'ten_1',
          asaasAccountStatus: 'NOT_CONFIGURED',
          asaasWalletId: null,
        },
      });
      prisma.batch.findMany = jest
        .fn()
        .mockResolvedValueOnce([{ ...defaultBatch, price: 0 }]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_free_ok' });

      const freeRes = await service.create('usr_1', validDto);
      expect(freeRes).toEqual({ id: 'reg_free_ok' });
    });
  });

  describe('findOne', () => {
    const mockReg = {
      id: 'reg_1',
      tenantId: 'ten_1',
      userId: 'usr_owner',
      metadata: {
        shirtSize: 'M',
        creditCardToken: 'tok_secret',
        asaasCustomerId: 'cus_secret',
      },
      payment: { id: 'pay_1', gatewayPaymentId: 'pay_asaas_internal' },
      event: { title: 'Evento 1', date: new Date() },
    };

    it('should return registration hiding gatewayPaymentId and tokens when requester is the owner', async () => {
      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce(mockReg);
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ id: 'usr_owner', role: 'PARTICIPANT' });

      const result = await service.findOne('reg_1', { id: 'usr_owner' });

      expect(result.payment.gatewayPaymentId).toBeUndefined();
      expect(result.metadata.creditCardToken).toBeUndefined();
      expect(result.metadata.shirtSize).toBe('M');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('should allow same-tenant ORGANIZER and deny different-tenant ORGANIZER', async () => {
      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce(mockReg);
      prisma.user.findUnique = jest.fn().mockResolvedValueOnce({
        id: 'usr_org_same',
        role: 'ORGANIZER',
        tenantId: 'ten_1',
      });

      const allowed = await service.findOne('reg_1', { id: 'usr_org_same' });
      expect(allowed.id).toBe('reg_1');
      expect(allowed.payment.gatewayPaymentId).toBeUndefined();

      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce(mockReg);
      prisma.user.findUnique = jest.fn().mockResolvedValueOnce({
        id: 'usr_org_other',
        role: 'ORGANIZER',
        tenantId: 'ten_other',
      });

      await expect(
        service.findOne('reg_1', { id: 'usr_org_other' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should return full payment details when requester is ADMIN or omitted', async () => {
      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce(mockReg);
      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ id: 'usr_admin', role: 'ADMIN' });

      const adminRes = await service.findOne('reg_1', { id: 'usr_admin' });
      expect(adminRes.payment.gatewayPaymentId).toBe('pay_asaas_internal');

      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce(mockReg);
      const internalRes = await service.findOne('reg_1');
      expect(internalRes.payment.gatewayPaymentId).toBe('pay_asaas_internal');
    });

    it('should throw NotFoundException if registration is missing or soft-deleted', async () => {
      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce(null);
      await expect(service.findOne('reg_none')).rejects.toThrow(
        NotFoundException,
      );

      prisma.registration.findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...mockReg, deletedAt: new Date() });
      await expect(service.findOne('reg_del')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('performance cache and idempotency', () => {
    const baseEvent = {
      id: 'evt_cache',
      tenantId: 'ten_1',
      tenant: {
        id: 'ten_1',
        asaasAccountStatus: 'APPROVED',
        asaasWalletId: '48548710-9baa-4ec1-a11f-9010193527c6',
      },
      status: 'PUBLISHED',
      date: new Date(Date.now() + 86400000 * 30),
      registrationOpensAt: new Date(Date.now() - 86400000 * 2),
      availableSlots: 100,
      hasKit: false,
      kitSizes: [],
    };
    const baseCategory = {
      id: 'cat_cache',
      eventId: 'evt_cache',
      name: 'Geral',
      minAge: null,
      maxAge: null,
      gender: 'MISTO',
      availableSlots: 50,
    };
    const baseBatch = {
      id: 'bat_cache',
      categoryId: 'cat_cache',
      name: '1º Lote',
      type: 'QUANTITY',
      position: 1,
      price: 50,
      maxQuantity: 100,
      soldQuantity: 0,
      active: true,
    };
    const baseDto: any = {
      eventId: 'evt_cache',
      categoryId: 'cat_cache',
      athleteBirthDate: '1995-01-01T00:00:00.000Z',
      athleteGender: 'MASCULINO',
    };

    // Deve reutilizar cache curto de leitura de usuário, evento, categoria e lotes e suportar expiração/eviction
    it('should reuse short-lived read caches and evict when full or expired', async () => {
      process.env.ENABLE_READ_CACHE_IN_TEST = 'true';

      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'usr_c', email: 'c@test.com', name: 'Cache' });
      prisma.event.findUnique = jest.fn().mockResolvedValue(baseEvent);
      prisma.category.findFirst = jest.fn().mockResolvedValue(baseCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValue([baseBatch]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_c1' })
        .mockResolvedValueOnce({ id: 'reg_c2' });

      await service.create('usr_c', baseDto);
      await service.create('usr_c', baseDto);

      expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.event.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.category.findFirst).toHaveBeenCalledTimes(1);
      expect(prisma.batch.findMany).toHaveBeenCalledTimes(1);

      // Força eviction (mapa > MAX_CACHE_SIZE) e expiração por TTL
      const eventCache = (service as any).eventCache as Map<string, any>;
      for (let i = 0; i < 2001; i++) {
        eventCache.set(`k_${i}`, { value: baseEvent, expiresAt: 0 });
      }
      const nowSpy = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.now() + 120_000);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_c3' });
      await service.create('usr_c', baseDto);
      expect(prisma.event.findUnique).toHaveBeenCalledTimes(2);
      nowSpy.mockRestore();
    });

    // Deve evitar inscrições duplicadas com Idempotency-Key (em andamento, já concluída e limpeza em erro)
    it('should enforce Idempotency-Key via Redis for in-progress, completed, and failed requests', async () => {
      const mockRedis = {
        set: jest.fn(),
        get: jest.fn(),
        del: jest.fn().mockResolvedValue(1),
      };
      (mockQueue as any).client = Promise.resolve(mockRedis);

      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'usr_id', email: 'i@test.com', name: 'Idem' });
      prisma.event.findUnique = jest.fn().mockResolvedValue(baseEvent);
      prisma.category.findFirst = jest.fn().mockResolvedValue(baseCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValue([baseBatch]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_idem_1', userId: 'usr_id' });

      // 1. Primeira requisição adquire lock e grava ID da inscrição
      mockRedis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce('OK');
      const first = await service.create(
        'usr_id',
        baseDto,
        '127.0.0.1',
        'key-abc',
      );
      expect(first.id).toBe('reg_idem_1');
      expect(mockRedis.set).toHaveBeenCalledWith(
        'idempotency:reg:usr_id:key-abc',
        'reg_idem_1',
        'EX',
        600,
      );

      // 2. Retry enquanto ainda está em processamento -> 409 Conflict
      mockRedis.set.mockResolvedValueOnce(null);
      mockRedis.get.mockResolvedValueOnce('IN_PROGRESS');
      await expect(
        service.create('usr_id', baseDto, '127.0.0.1', 'key-abc'),
      ).rejects.toThrow(ConflictException);

      // 3. Retry após já ter sido criada -> retorna mesma inscrição via findOne
      mockRedis.set.mockResolvedValueOnce(null);
      mockRedis.get.mockResolvedValueOnce('reg_idem_1');
      prisma.registration.findUnique = jest.fn().mockResolvedValueOnce({
        id: 'reg_idem_1',
        userId: 'usr_id',
        tenantId: 'ten_1',
        metadata: {},
      });
      const replay = await service.create(
        'usr_id',
        baseDto,
        '127.0.0.1',
        'key-abc',
      );
      expect(replay.id).toBe('reg_idem_1');
      expect(prisma.registration.create).toHaveBeenCalledTimes(1);

      // 4. Erro antes de persistir -> remove lock do Redis para permitir nova tentativa
      mockRedis.set.mockResolvedValueOnce('OK');
      prisma.event.findUnique = jest.fn().mockResolvedValueOnce(null);
      await expect(
        service.create('usr_id', baseDto, '127.0.0.1', 'key-err'),
      ).rejects.toThrow(NotFoundException);
      expect(mockRedis.del).toHaveBeenCalledWith(
        'idempotency:reg:usr_id:key-err',
      );
    });

    // Deve continuar normalmente quando idempotency-key for enviado mas a fila não expuser client Redis
    it('should proceed normally when queue does not expose a Redis client', async () => {
      prisma.user.findUnique = jest.fn().mockResolvedValue({
        id: 'usr_nc',
        email: 'n@test.com',
        name: 'NoClient',
      });
      prisma.event.findUnique = jest.fn().mockResolvedValue(baseEvent);
      prisma.category.findFirst = jest.fn().mockResolvedValue(baseCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValue([baseBatch]);
      prisma.registration.create = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reg_noclient' });

      const res = await service.create(
        'usr_nc',
        baseDto,
        '127.0.0.1',
        'key-noclient',
      );
      expect(res.id).toBe('reg_noclient');
    });

    // Deve coalescer leituras simultâneas em cache frio (single-flight) para evitar cache stampede
    it('should coalesce concurrent cold-cache reads with single-flight promises', async () => {
      process.env.ENABLE_READ_CACHE_IN_TEST = 'true';

      let resolveEvent!: (v: any) => void;
      const eventPromise = new Promise((r) => {
        resolveEvent = r;
      });

      prisma.user.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'usr_sf', email: 'sf@test.com', name: 'SF' });
      prisma.event.findUnique = jest.fn().mockReturnValue(eventPromise);
      prisma.category.findFirst = jest.fn().mockResolvedValue(baseCategory);
      prisma.batch.findMany = jest.fn().mockResolvedValue([baseBatch]);
      prisma.registration.create = jest
        .fn()
        .mockImplementation(() => Promise.resolve({ id: 'reg_sf' }));

      const pending = Promise.all([
        service.create('usr_sf', baseDto),
        service.create('usr_sf', baseDto),
        service.create('usr_sf', baseDto),
        service.create('usr_sf', baseDto),
        service.create('usr_sf', baseDto),
      ]);

      resolveEvent(baseEvent);
      const results = await pending;

      expect(results).toHaveLength(5);
      expect(prisma.event.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.category.findFirst).toHaveBeenCalledTimes(1);
      expect(prisma.batch.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    });
  });
});
