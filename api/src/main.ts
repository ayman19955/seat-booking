import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { config } from './config';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Every response says which API instance answered (api-1 or api-2).
  // Tests use it to prove that nginx spreads requests over both instances.
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Instance', config.instanceName);
    next();
  });

  // On SIGTERM (docker compose stop), run the modules' shutdown hooks:
  // DatabaseModule ends the pg pool, RedisModule closes the Redis connection.
  app.enableShutdownHooks();

  await app.listen(config.port);
}
void bootstrap();
