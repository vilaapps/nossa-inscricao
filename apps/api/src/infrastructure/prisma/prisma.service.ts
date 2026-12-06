import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

  /**
   * Retorna uma instância do Prisma Client vinculada a uma transação com isolamento de RLS
   * (tenant, usuário e papel) configurada de forma parametrizada e segura.
   */
  withTenant(tenantId: string, userId?: string, userRole?: string) {
    const prisma = this;
    return this.$extends({
      query: {
        $allModels: {
          async $allOperations({ args, query }) {
            return prisma.$transaction(async (tx: any) => {
              await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;

              if (userId) {
                await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId}, true)`;
              }

              if (userRole) {
                await tx.$executeRaw`SELECT set_config('app.current_user_role', ${userRole}, true)`;
              }

              return query(args);
            });
          },
        },
      },
    });
  }
}
