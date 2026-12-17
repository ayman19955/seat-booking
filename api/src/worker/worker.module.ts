import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { HoldsRepository } from '../holds/holds.repository';
import { WaitlistRepository } from '../waitlist/waitlist.repository';
import { ExpiryLoop } from './expiry.loop';
import { WaitlistLoop } from './waitlist.loop';

// Root module of the worker process. It doesn't import HoldsModule or WaitlistModule:
// the worker needs the repositories, not the controllers or the services.
// Two loops run side by side: ExpiryLoop (expire due holds) and WaitlistLoop
// (turn release jobs into waitlist offers).
@Module({
  imports: [DatabaseModule],
  providers: [HoldsRepository, WaitlistRepository, ExpiryLoop, WaitlistLoop],
})
export class WorkerModule {}
