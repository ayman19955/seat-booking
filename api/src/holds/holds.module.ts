import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { EventsRepository } from '../events/events.repository';
import { RedisModule } from '../redis/redis.module';
import { HoldRateLimiter } from './hold-rate-limiter';
import { HoldsController } from './holds.controller';
import { HoldsRepository } from './holds.repository';
import { HoldsService } from './holds.service';

@Module({
  // RedisModule: the rate limiter's counts live in Redis, shared by both API instances.
  imports: [DatabaseModule, RedisModule],
  controllers: [HoldsController],
  // EventsRepository: the hold transaction checks that the event exists.
  providers: [HoldsService, HoldsRepository, EventsRepository, HoldRateLimiter],
})
export class HoldsModule {}
