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
import { WaitlistRepository } from '../waitlist/waitlist.repository';
import { processOneRelease } from './process-one-release';

// The waitlist worker's loop, shaped like ExpiryLoop: process release jobs one by one
// until none is pending, then sleep 500 ms and look again. Both worker processes run it;
// SKIP LOCKED in claimPendingRelease keeps them from taking the same job.
@Injectable()
export class WaitlistLoop
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(WaitlistLoop.name);
  private running = false;
  private loopDone: Promise<void> = Promise.resolve();

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly holdsRepository: HoldsRepository,
    private readonly waitlistRepository: WaitlistRepository,
  ) {}

  // Starts the loop WITHOUT awaiting it: Nest waits for this hook to finish
  // before startup is done, and the loop never finishes on its own.
  onApplicationBootstrap() {
    this.running = true;
    this.loopDone = this.runLoop();
    this.logger.log(`waitlist loop started (${config.workerName})`);
  }

  // On SIGTERM: stop after the current job and wait for that round to end.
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
          (await processOneRelease(
            this.pool,
            this.holdsRepository,
            this.waitlistRepository,
          ))
        ) {
          // Processed one; look for the next pending job right away.
        }
      } catch (error) {
        // Log and keep going: the failed job was rolled back and its attempts counted,
        // so it is still pending and a later round tries it again.
        this.logger.error(
          `Release job failed: ${String(error)}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    this.logger.log(`waitlist loop stopped (${config.workerName})`);
  }
}
