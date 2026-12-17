import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';

// The worker process (`node dist/worker.js`). The same Nest container as the API,
// but without an HTTP server: an "application context", like `php artisan queue:work`.
// Creating it runs onApplicationBootstrap, which starts the expiry and waitlist loops.
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);

  // On SIGTERM (docker compose stop): the loop finishes its current round
  // (beforeApplicationShutdown), then DatabaseModule ends the pg pool.
  app.enableShutdownHooks();
}
void bootstrap();
