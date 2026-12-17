import { Controller, Get, Inject, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { config } from '../config';
import { PG_POOL } from '../database/database.module';
import { REDIS } from '../redis/redis.module';

@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  // GET /health → 200 when PostgreSQL and Redis both answer, otherwise 503 with the same shape.
  // Docker's healthcheck calls it, so it needs no X-User-Id.
  @Get('health')
  async health(@Res({ passthrough: true }) res: Response) {
    let database: 'ok' | 'error' = 'ok';
    try {
      await this.pool.query('SELECT 1');
    } catch (error) {
      database = 'error';
      this.logger.warn(`Database check failed: ${String(error)}`);
    }

    let redis: 'ok' | 'error' = 'ok';
    try {
      await this.redis.ping();
    } catch (error) {
      redis = 'error';
      this.logger.warn(`Redis check failed: ${String(error)}`);
    }

    const healthy = database === 'ok' && redis === 'ok';
    res.status(healthy ? 200 : 503);
    return {
      status: healthy ? 'ok' : 'error',
      instance: config.instanceName,
      database,
      redis,
    };
  }
}
