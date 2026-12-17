import { Module } from '@nestjs/common';
import { EventsModule } from './events/events.module';
import { HealthModule } from './health/health.module';
import { HoldsModule } from './holds/holds.module';
import { MeModule } from './me/me.module';
import { WaitlistModule } from './waitlist/waitlist.module';

// Root module of the API process. Each feature module is listed here.
@Module({
  imports: [HealthModule, EventsModule, HoldsModule, WaitlistModule, MeModule],
})
export class AppModule {}
