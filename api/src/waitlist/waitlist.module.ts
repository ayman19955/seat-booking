import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { EventsRepository } from '../events/events.repository';
import { WaitlistController } from './waitlist.controller';
import { WaitlistRepository } from './waitlist.repository';
import { WaitlistService } from './waitlist.service';

@Module({
  imports: [DatabaseModule],
  controllers: [WaitlistController],
  // EventsRepository: joining checks that the event and the section exist.
  providers: [WaitlistService, WaitlistRepository, EventsRepository],
})
export class WaitlistModule {}
