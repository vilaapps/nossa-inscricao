import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { createHash, timingSafeEqual } from 'node:crypto';
import { QueueName, WebhookJobData } from '@syncflow/shared';
import { PrismaService } from '../infrastructure/prisma/prisma.service';

@Injectable()
export class WebhooksService {
  constructor(
    @InjectQueue(QueueName.WEBHOOK)
    private readonly webhookQueue: Queue,
    private readonly prisma: PrismaService,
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

  private resolveExternalEventId(body: Record<string, unknown>): string {
    if (typeof body.id === 'string' && body.id.trim().length > 0) {
      return body.id.trim();
    }
    const digest = createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');
    return `evt_hash_${digest}`;
  }

  private extractAccountId(body: Record<string, unknown>): string | null {
    const account = body.account as Record<string, unknown> | undefined;
    if (account && typeof account.id === 'string' && account.id.trim()) {
      return account.id.trim();
    }
    return null;
  }

  async handleAsaasWebhook(
    body: Record<string, unknown>,
    accessToken: string,
  ): Promise<{ success: boolean; duplicate?: boolean }> {
    this.verifyWebhookToken(accessToken);

    if (!body || typeof body.event !== 'string' || !body.event.trim()) {
      throw new BadRequestException('Invalid webhook payload: missing event');
    }

    const eventType = body.event.trim();
    const externalEventId = this.resolveExternalEventId(body);
    const asaasAccountId = this.extractAccountId(body);

    let webhookEventId: string;

    try {
      const saved = await this.prisma.webhookEvent.create({
        data: {
          provider: 'asaas',
          externalEventId,
          eventType,
          asaasAccountId,
          status: 'PENDING',
          payload: body as any,
        },
      });
      webhookEventId = saved.id;
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const existing = await this.prisma.webhookEvent.findUnique({
          where: { externalEventId },
        });
        if (existing && existing.status === 'FAILED') {
          await this.prisma.webhookEvent.update({
            where: { id: existing.id },
            data: { status: 'PENDING', errorMessage: null },
          });
          webhookEventId = existing.id;
        } else {
          return { success: true, duplicate: true };
        }
      } else {
        throw err;
      }
    }

    const jobData: WebhookJobData = {
      provider: 'asaas',
      event: eventType,
      payload: body,
      signature: 'verified',
      receivedAt: new Date().toISOString(),
      webhookEventId,
      externalEventId,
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
