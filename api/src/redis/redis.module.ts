import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { config } from '../config';

// The name other classes use to ask for the client: @Inject(REDIS) private readonly redis: Redis
export const REDIS = 'REDIS';

// One Redis client per process, shared by every module that imports RedisModule.
@Module({
  providers: [
    {
      provide: REDIS,
      useFactory: () => new Redis(config.redisUrl),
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
