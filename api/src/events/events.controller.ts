import { Controller, Get, Headers, Param, UseGuards } from '@nestjs/common';
import { UserIdGuard } from '../common/user-id.guard';
import { EventsService } from './events.service';

// HTTP only: the routes, the X-User-Id guard, and the response bodies.
@Controller()
@UseGuards(UserIdGuard)
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  // GET /events/:eventId → { id, name, startsAt, timezone, sections }
  @Get('events/:eventId')
  async getEvent(@Param('eventId') eventId: string) {
    const { event, sections } = await this.eventsService.getEvent(eventId);
    return {
      id: event.id,
      name: event.name,
      startsAt: event.starts_at.toISOString(), // UTC, e.g. 2027-06-20T17:00:00.000Z
      timezone: event.timezone,
      sections,
    };
  }

  // GET /events/:eventId/seats → [{ seatId, section, row, number, status }]
  @Get('events/:eventId/seats')
  async listSeats(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string, // already checked by UserIdGuard
  ) {
    const seats = await this.eventsService.listSeats(eventId, userId);
    return seats.map((seat) => ({
      seatId: seat.seat_id,
      section: seat.section,
      row: seat.row_no,
      number: seat.seat_no,
      status: seat.status,
    }));
  }
}
