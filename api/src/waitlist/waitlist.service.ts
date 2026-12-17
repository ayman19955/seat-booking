import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { ApiError } from '../common/api-error';
import { isUuid } from '../common/is-uuid';
import { PG_POOL } from '../database/database.module';
import {
  isUniqueViolation,
  WAITLIST_ONE_WAITING_PER_USER_SECTION,
} from '../database/pg-errors';
import { EventsRepository } from '../events/events.repository';
import { WaitlistRepository } from './waitlist.repository';

// Join and leave the waitlist. Every write here is a single statement guarded by the
// database (a unique index, a conditional UPDATE), so it runs on the pool with no
// transaction. The offers are made by the waitlist worker, not here.
@Injectable()
export class WaitlistService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly waitlistRepository: WaitlistRepository,
    private readonly eventsRepository: EventsRepository,
  ) {}

  async joinWaitlist(
    eventId: string,
    userId: string,
    section: string,
    count: number,
  ) {
    const eventExists = await this.eventsRepository.eventExists(
      this.pool,
      eventId,
    );
    if (!eventExists) {
      throw new ApiError(404, 'EVENT_NOT_FOUND', `Event ${eventId} not found`);
    }

    const sections = await this.eventsRepository.listSections(
      this.pool,
      eventId,
    );
    if (!sections.includes(section)) {
      throw new ApiError(
        400,
        'INVALID_REQUEST',
        `Unknown section: ${section}. Sections: ${sections.join(', ')}`,
      );
    }

    // One waiting entry per user per section: the unique index
    // waitlist_one_waiting_per_user_section rejects a second one.
    let entry: { id: string; seq: string };
    try {
      entry = await this.waitlistRepository.insertEntry(this.pool, {
        eventId,
        userId,
        section,
        count,
      });
    } catch (error) {
      if (isUniqueViolation(error, WAITLIST_ONE_WAITING_PER_USER_SECTION)) {
        throw new ApiError(
          409,
          'ALREADY_ON_WAITLIST',
          `You are already on the waitlist for section ${section}`,
        );
      }
      throw error;
    }

    const position = await this.waitlistRepository.positionOf(
      this.pool,
      eventId,
      section,
      entry.seq,
    );
    return { id: entry.id, section, count, position };
  }

  async leaveWaitlist(entryId: string, userId: string): Promise<void> {
    if (!isUuid(entryId)) {
      throw new ApiError(
        404,
        'WAITLIST_ENTRY_NOT_FOUND',
        `Waitlist entry ${entryId} not found`,
      );
    }

    const cancelled = await this.waitlistRepository.cancelWaitingEntry(
      this.pool,
      entryId,
      userId,
    );
    if (cancelled) {
      return;
    }

    const entry = await this.waitlistRepository.findEntry(
      this.pool,
      entryId,
      userId,
    );
    if (entry === null) {
      // Also when the entry belongs to someone else: we don't say it exists.
      throw new ApiError(
        404,
        'WAITLIST_ENTRY_NOT_FOUND',
        `Waitlist entry ${entryId} not found`,
      );
    }
    // Already offered or cancelled: nothing to change (an offer is cancelled with
    // DELETE /holds/:holdId). Answer 204 like a successful leave.
  }
}
