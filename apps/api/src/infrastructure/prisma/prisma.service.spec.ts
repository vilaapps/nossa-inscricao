import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from './prisma.service';

const mockConnect = jest.fn().mockResolvedValue(undefined);
const mockDisconnect = jest.fn().mockResolvedValue(undefined);
const mockExtends = jest.fn();
const mockTransaction = jest.fn();

jest.mock('@prisma/client', () => {
  return {
    PrismaClient: class {
      $connect = mockConnect;
      $disconnect = mockDisconnect;
      $extends = mockExtends;
      $transaction = mockTransaction;
    },
  };
});

describe('PrismaService', () => {
  let service: PrismaService;

  beforeEach(async () => {
    jest.clearAllMocks();

    mockExtends.mockImplementation(function (this: unknown) {
      return this;
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [PrismaService],
    }).compile();

    service = module.get<PrismaService>(PrismaService);
  });

  it('should connect to the database on module init', async () => {
    await service.onModuleInit();
    expect(mockConnect).toHaveBeenCalled();
  });

  it('should disconnect from the database on module destroy', async () => {
    await service.onModuleDestroy();
    expect(mockDisconnect).toHaveBeenCalled();
  });

  it('should extend prisma client with RLS configurations including userId and userRole', async () => {
    let capturedConfig: any = null;
    mockExtends.mockImplementation(function (this: unknown, config: unknown) {
      capturedConfig = config;
      return this;
    });

    service.withTenant('org-123', 'user-456', 'ORGANIZER');

    expect(mockExtends).toHaveBeenCalled();
    expect(capturedConfig).toBeDefined();

    const mockTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
    };
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) => callback(mockTx),
    );

    const mockQuery = jest.fn().mockResolvedValue('query-result');
    const result = await capturedConfig.query.$allModels.$allOperations({
      model: 'Event',
      operation: 'findMany',
      args: { where: { id: '1' } },
      query: mockQuery,
    });

    expect(result).toBe('query-result');
    expect(mockTx.$executeRaw).toHaveBeenCalledTimes(3);
    expect(mockQuery).toHaveBeenCalledWith({ where: { id: '1' } });
  });

  it('should configure only tenantId in query if userId and userRole are omitted', async () => {
    let capturedConfig: any = null;
    mockExtends.mockImplementation(function (this: unknown, config: unknown) {
      capturedConfig = config;
      return this;
    });

    service.withTenant('org-123');

    const mockTx = {
      $executeRaw: jest.fn().mockResolvedValue(undefined),
    };
    mockTransaction.mockImplementation(
      async (callback: (tx: unknown) => unknown) => callback(mockTx),
    );

    const mockQuery = jest.fn().mockResolvedValue('result');
    await capturedConfig.query.$allModels.$allOperations({
      model: 'Event',
      operation: 'findMany',
      args: {},
      query: mockQuery,
    });

    expect(mockTx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
