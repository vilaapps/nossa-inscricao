import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { timingSafeEqual } from 'node:crypto';
import { QueueName, WebhookJobData } from '@syncflow/shared';

@Injectable()
export class WebhooksService {
  constructor(
    @InjectQueue(QueueName.WEBHOOK)
    private readonly webhookQueue: Queue,
  ) {}

  private verifyWebhookToken(providedToken: string): void {
    const expectedToken = process.env.ASAAS_WEBHOOK_TOKEN?.trim();
    if (!expectedToken) {
      throw new UnauthorizedException(
        'Asaas webhook authentication token is not configured',
      );
    }

    const cleanProvided = (providedToken || '').trim();
    const expectedBuf = Buffer.from(expectedToken, 'utf8');
    const providedBuf = Buffer.from(cleanProvided, 'utf8');

    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      throw new UnauthorizedException('Invalid Asaas webhook token');
    }
  }

  async handleAsaasWebhook(
    body: Record<string, unknown>,
    accessToken: string,
  ): Promise<{ success: boolean }> {
    this.verifyWebhookToken(accessToken);

    if (!body || typeof body.event !== 'string' || !body.event.trim()) {
      throw new BadRequestException('Invalid webhook payload: missing event');
    }

    const jobData: WebhookJobData = {
      provider: 'asaas',
      event: body.event,
      payload: body,
      signature: 'verified',
      receivedAt: new Date().toISOString(),
    };

    await this.webhookQueue.add('process-webhook', jobData, {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
    });

    return { success: true };
  }
}
