import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { EventsRepository } from '../events/events.repository';
import { HoldsController } from './holds.controller';
import { HoldsRepository } from './holds.repository';
import { HoldsService } from './holds.service';

@Module({
  imports: [DatabaseModule],
  controllers: [HoldsController],
  // EventsRepository: the hold transaction checks that the event exists.
  providers: [HoldsService, HoldsRepository, EventsRepository],
})
export class HoldsModule {}
