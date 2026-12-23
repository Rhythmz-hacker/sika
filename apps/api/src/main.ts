import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadConfig } from './config.js';
import { createCorsOptions } from './cors.js';

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableCors(createCorsOptions(config.corsAllowedOrigins));
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  http.set('trust proxy', 1);
  http.use((_req: unknown, res: { setHeader: (k: string, v: string) => void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });
  app.enableShutdownHooks();
  await app.listen(config.port);
  console.log(`Sika API listening on port ${config.port}`);
}

bootstrap().catch((err) => {
  console.error('Failed to start Sika API:', err);
  process.exit(1);
});
