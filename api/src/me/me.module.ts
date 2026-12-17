import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MeController } from './me.controller';
import { MeRepository } from './me.repository';
import { MeService } from './me.service';

@Module({
  imports: [DatabaseModule],
  controllers: [MeController],
  providers: [MeService, MeRepository],
})
export class MeModule {}
