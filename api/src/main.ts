import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { ApiErrorFilter } from './common/api-error.filter';
import { config } from './config';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Every response says which API instance answered (api-1 or api-2).
  // Tests use it to prove that nginx spreads requests over both instances.
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Instance', config.instanceName);
    next();
  });

  // Every error, from any route (and the 404 for unknown routes), becomes
  // { "error": { "code", "message" } }.
  app.useGlobalFilters(new ApiErrorFilter());

  // Lets the web page (http://localhost:3000) call the API (http://localhost:8080) from the browser.
  // Any origin: there are no cookies or secrets to protect.
  app.enableCors({
    origin: '*',
    // The request headers the page may send.
    allowedHeaders: ['Content-Type', 'X-User-Id', 'Idempotency-Key'],
    // Response headers the page's JavaScript may read. Browsers hide all others,
    // so without this the page couldn't read Retry-After on a 429.
    exposedHeaders: ['Retry-After', 'X-Instance', 'Idempotent-Replayed'],
  });

  // On SIGTERM (docker compose stop), run the modules' shutdown hooks:
  // DatabaseModule ends the pg pool, RedisModule closes the Redis connection.
  app.enableShutdownHooks();

  await app.listen(config.port);
}
void bootstrap();
