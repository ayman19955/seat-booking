import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { config } from '../config';

// The name other classes use to ask for the client: @Inject(REDIS) private readonly redis: Redis
export const REDIS = 'REDIS';

// One Redis client per process, shared by every module that imports RedisModule.
// It fails fast when Redis is down, so a hold request gets a quick 503 instead of hanging.
@Module({
  providers: [
    {
      provide: REDIS,
      useFactory: () =>
        new Redis(config.redisUrl, {
          // Not connected: reject a command at once instead of queueing it until Redis is back.
          enableOfflineQueue: false,
          // Connected but no answer within 1 s: reject the command.
          commandTimeout: 1000,
          // A command sent just before the connection dropped is retried once, then rejected.
          maxRetriesPerRequest: 1,
        }),
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  // Runs on SIGTERM (enableShutdownHooks in main.ts): closes the connection cleanly.
  async onApplicationShutdown() {
    await this.redis.quit();
  }
}
