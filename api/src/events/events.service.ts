import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { ApiError } from '../common/api-error';
import { PG_POOL } from '../database/database.module';
import { EventsRepository } from './events.repository';

// Reads for one event. Each read is a single statement, so it runs on the pool
// (no transaction). The service decides the business errors; the SQL is in the repository.
@Injectable()
export class EventsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly eventsRepository: EventsRepository,
  ) {}

  async getEvent(eventId: string) {
    const event = await this.eventsRepository.findEvent(this.pool, eventId);
    if (event === null) {
      throw new ApiError(404, 'EVENT_NOT_FOUND', `Event ${eventId} not found`);
    }
    const sections = await this.eventsRepository.listSections(
      this.pool,
      eventId,
    );
    return { event, sections };
  }

  // userId: the viewer, so their own held seats come back as 'mine'.
  async listSeats(eventId: string, userId: string) {
    const exists = await this.eventsRepository.eventExists(this.pool, eventId);
    if (!exists) {
      throw new ApiError(404, 'EVENT_NOT_FOUND', `Event ${eventId} not found`);
    }
    return this.eventsRepository.listSeatsWithStatus(
      this.pool,
      eventId,
      userId,
    );
  }
}
