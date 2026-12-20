import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.config';
import { getCorsOptions } from './cors.config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Prefixo global, validação centralizada e filtro de exceções mascarado
  configureApp(app);

  // CORS estrito com allowlist HTTPS em produção
  app.enableCors(getCorsOptions());

  // Swagger habilitado exclusivamente fora de produção
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('SyncFlow API')
      .setDescription(
        'API de alto desempenho para inscrições em eventos do SyncFlow',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  const port = process.env.PORT ?? process.env.API_PORT ?? 3001;
  await app.listen(port);
  console.log(`🚀 API do SyncFlow rodando em: http://localhost:${port}/api`);
}
bootstrap();
