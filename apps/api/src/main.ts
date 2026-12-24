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

  // Graceful SIGTERM/SIGINT shutdown within 20s: stop accepting new connections,
  // drain in-flight HTTP requests, and let Nest OnModuleDestroy close DB & Redis.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; draining requests (max 20s)...`);
    const forceTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out after 20s; forcing exit.');
      process.exit(1);
    }, 20_000);
    forceTimer.unref();

    app
      .close()
      .then(() => {
        clearTimeout(forceTimer);
        process.exit(0);
      })
      .catch((err) => {
        console.error('Error during graceful shutdown:', err);
        process.exit(1);
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  await app.listen(config.port, '0.0.0.0');
  console.log(`Sika API listening on 0.0.0.0:${config.port}`);
}

bootstrap().catch((err) => {
  console.error('Failed to start Sika API:', err);
  process.exit(1);
});
