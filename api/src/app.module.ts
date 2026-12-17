import { Module } from '@nestjs/common';
import { EventsModule } from './events/events.module';
import { HealthModule } from './health/health.module';

// Root module of the API process. Each feature module is listed here.
@Module({
  imports: [HealthModule, EventsModule],
})
export class AppModule {}
