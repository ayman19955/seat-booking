import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { config } from '../config';

// The name other classes use to ask for the pool: @Inject(PG_POOL) private readonly pool: Pool
export const PG_POOL = 'PG_POOL';

// One pg connection pool per process. Nest creates a module only once,
// so every feature module that imports DatabaseModule gets this same pool.
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: () =>
        new Pool({
          connectionString: config.databaseUrl,
          max: config.dbPoolSize,
        }),
    },
  ],
  exports: [PG_POOL],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  // Runs on SIGTERM (enableShutdownHooks in main.ts): closes all connections cleanly.
  async onApplicationShutdown() {
    await this.pool.end();
  }
}
