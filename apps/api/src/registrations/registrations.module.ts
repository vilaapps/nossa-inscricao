import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QueueName } from '@syncflow/shared';
import { RegistrationsController } from './registrations.controller';
import { RegistrationsService } from './registrations.service';
import { ReceiptService } from './receipt.service';
import { VerificationController } from './verification.controller';
import { AsaasTokenizerService } from './asaas-tokenizer.service';

@Module({
  imports: [
    BullModule.registerQueue({
      name: QueueName.REGISTRATION,
      defaultJobOptions: {
        removeOnComplete: {
          count: 1000,
          age: 3600,
        },
        removeOnFail: {
          count: 200,
          age: 604800,
        },
      },
    }),
  ],
  controllers: [RegistrationsController, VerificationController],
  providers: [RegistrationsService, ReceiptService, AsaasTokenizerService],
  exports: [RegistrationsService, ReceiptService],
})
export class RegistrationsModule {}
