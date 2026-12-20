import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './infrastructure/prisma/prisma.module';
import { RegistrationsModule } from './registrations/registrations.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { CouponsModule } from './coupons/coupons.module';
import { LoggingMiddleware } from './infrastructure/logging/logging.middleware';
import { SecurityHeadersMiddleware } from './infrastructure/security/security-headers.middleware';
import { RateLimitGuard } from './infrastructure/security/rate-limit.guard';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => {
        const redisUrl =
          configService.get<string>('REDIS_URL') ||
          configService.get<string>('UPSTASH_REDIS_URL');
        return {
          connection: redisUrl
            ? {
                url: redisUrl,
                family: 0,
                maxRetriesPerRequest: null,
                enableReadyCheck: false,
              }
            : {
                host: configService.get<string>('REDIS_HOST') || '127.0.0.1',
                port: parseInt(
                  configService.get<string>('REDIS_PORT') || '6379',
                  10,
                ),
                maxRetriesPerRequest: null,
                enableReadyCheck: false,
              },
        };
      },
      inject: [ConfigService],
    }),
    PrismaModule,
    RegistrationsModule,
    WebhooksModule,
    CouponsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: RateLimitGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(SecurityHeadersMiddleware, LoggingMiddleware)
      .forRoutes('{*path}');
  }
}
