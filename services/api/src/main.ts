import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { configureApp } from './bootstrap.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  configureApp(app);
  const config = app.get(ConfigService);
  const port = config.getOrThrow<number>('PORT');
  await app.listen(port, '0.0.0.0');
  // Large evidence uploads over mobile networks need more than Node's default 5-minute limit.
  const server = app.getHttpServer() as import('node:http').Server;
  server.requestTimeout = config.getOrThrow<number>('UPLOAD_REQUEST_TIMEOUT_MS');
}

try {
  await bootstrap();
} catch (err) {
  // Never exit 0 on a failed start – orchestrators and restart policies rely on the code.
  console.error('Fatal: API failed to start', err);
  process.exit(1);
}
