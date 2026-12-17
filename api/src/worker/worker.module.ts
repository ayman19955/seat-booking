import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { HoldsRepository } from '../holds/holds.repository';
import { ExpiryLoop } from './expiry.loop';

// Root module of the worker process. It doesn't import HoldsModule: the worker needs
// the repository, not the controller or the service.
@Module({
  imports: [DatabaseModule],
  providers: [HoldsRepository, ExpiryLoop],
})
export class WorkerModule {}
