import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module';

// Root module of the API process. Each feature module is listed here.
@Module({
  imports: [HealthModule],
})
export class AppModule {}
