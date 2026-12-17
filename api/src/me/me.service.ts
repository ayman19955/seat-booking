import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { MeRepository } from './me.repository';

// GET /me: separate single-statement reads, so they run on the pool (no transaction).
@Injectable()
export class MeService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly meRepository: MeRepository,
  ) {}

  async getMe(userId: string) {
    const activeHold = await this.meRepository.findActiveHold(
      this.pool,
      userId,
    );
    const bookings = await this.meRepository.listBookings(this.pool, userId);
    const waitlist = await this.meRepository.listWaitlistEntries(
      this.pool,
      userId,
    );
    const serverTime = await this.meRepository.serverTime(this.pool);
    return { activeHold, bookings, waitlist, serverTime };
  }
}
