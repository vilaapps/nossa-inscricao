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
});
