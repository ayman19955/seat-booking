import {
  BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { Pool } from 'pg';
import { config } from '../config';
import { PG_POOL } from '../database/database.module';
import { HoldsRepository } from '../holds/holds.repository';
import { expireOneHold } from './expire-one-hold';

// The expiry worker's loop, like `php artisan queue:work`: expire due holds one by one
// until none is due, then sleep 500 ms and look again. Both worker processes run it;
// SKIP LOCKED in lockOneDueHold keeps them from taking the same hold.
@Injectable()
export class ExpiryLoop
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(ExpiryLoop.name);
  private running = false;
  private loopDone: Promise<void> = Promise.resolve();

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly holdsRepository: HoldsRepository,
  ) {}

  // Starts the loop WITHOUT awaiting it: Nest waits for this hook to finish
  // before startup is done, and the loop never finishes on its own.
  onApplicationBootstrap() {
    this.running = true;
    this.loopDone = this.runLoop();
    this.logger.log(`expiry loop started (${config.workerName})`);
  }

  // On SIGTERM: stop after the current hold and wait for that round to end.
  // DatabaseModule ends the pool afterwards, in onApplicationShutdown.
  async beforeApplicationShutdown() {
    this.running = false;
    await this.loopDone;
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        while (
          this.running &&
          (await expireOneHold(this.pool, this.holdsRepository))
        ) {
          // Expired one; look for the next due hold right away.
        }
      } catch (error) {
        // Log and keep going: the failed expiry was rolled back, so the hold is
        // still due and the next round tries it again.
        this.logger.error(
          `Expiry failed: ${String(error)}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    this.logger.log(`expiry loop stopped (${config.workerName})`);
  }
}
