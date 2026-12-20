import { Worker } from 'bullmq';
import { QueueName } from '@syncflow/shared';
import { redisConnection } from './config/redis';
import { getQueue } from './config/queues';
import { processRegistration } from './processors/registration.processor';
import { processPayment } from './processors/payment.processor';
import { processWebhook } from './processors/webhook.processor';
import { processEmail } from './processors/email.processor';

const workers: Worker[] = [];

async function bootstrap(): Promise<void> {
  console.log('🚀 SyncFlow Workers starting...');

  // Configura repeatable job para varredura de expiração (rodando a cada 2 minutos)
  const registrationQueue = getQueue(QueueName.REGISTRATION);
  await registrationQueue.add(
    'cleanup-expired-registrations',
    {},
    {
      repeat: {
        pattern: '*/2 * * * *',
      },
    }
  );
  console.log('⏰ Scheduled repeatable job: cleanup-expired-registrations (every 2 minutes)');

  // Configuração base otimizada para reduzir comandos no Redis (Upstash)
  const baseWorkerOptions = {
    connection: redisConnection,
    // Aumenta o tempo de checagem de jobs travados de 30s para 5 minutos
    stalledInterval: 300000,
  };

  const registrationConcurrency =
    Number(process.env.REGISTRATION_WORKER_CONCURRENCY) || 10;
  const paymentConcurrency =
    Number(process.env.PAYMENT_WORKER_CONCURRENCY) || 10;
  const webhookConcurrency =
    Number(process.env.WEBHOOK_WORKER_CONCURRENCY) || 10;
  const emailConcurrency =
    Number(process.env.EMAIL_WORKER_CONCURRENCY) || 5;

  const registrationWorker = new Worker(QueueName.REGISTRATION, processRegistration, {
    ...baseWorkerOptions,
    concurrency: registrationConcurrency,
  });

  const paymentWorker = new Worker(QueueName.PAYMENT, processPayment, {
    ...baseWorkerOptions,
    concurrency: paymentConcurrency,
  });

  const webhookWorker = new Worker(QueueName.WEBHOOK, processWebhook, {
    ...baseWorkerOptions,
    concurrency: webhookConcurrency,
  });

  const emailWorker = new Worker(QueueName.EMAIL, processEmail, {
    ...baseWorkerOptions,
    concurrency: emailConcurrency,
  });

  workers.push(registrationWorker, paymentWorker, webhookWorker, emailWorker);

  // Registra logs de monitoramento unificados para os workers
  workers.forEach((worker) => {
    worker.on('failed', (job, err) => {
      console.error(`❌ Job ${job?.id} in queue ${worker.name} failed:`, err);
    });
    worker.on('completed', (job) => {
      console.log(`✅ Job ${job?.id} in queue ${worker.name} completed`);
    });
  });

  console.log(`📋 Registered queues: ${Object.values(QueueName).join(', ')}`);
  console.log('✅ All workers initialized and listening');
}

async function gracefulShutdown(): Promise<void> {
  console.log('🛑 Graceful shutdown initiated...');

  await Promise.all(workers.map((worker) => worker.close()));

  console.log('👋 All workers closed. Exiting.');
  process.exit(0);
}

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

bootstrap().catch((error) => {
  console.error('❌ Failed to start workers:', error);
  process.exit(1);
});
