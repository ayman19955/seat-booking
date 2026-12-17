import { Controller, Get, Headers, UseGuards } from '@nestjs/common';
import { UserIdGuard } from '../common/user-id.guard';
import { MeService } from './me.service';

// HTTP only: the X-User-Id guard and the response body.
@Controller()
@UseGuards(UserIdGuard)
export class MeController {
  constructor(private readonly meService: MeService) {}

  // GET /me → { activeHold, bookings, waitlist, serverTime }
  @Get('me')
  async getMe(@Headers('x-user-id') userId: string) {
    const { activeHold, bookings, waitlist, serverTime } =
      await this.meService.getMe(userId);
    return {
      activeHold:
        activeHold === null
          ? null
          : {
              holdId: activeHold.id,
              eventId: activeHold.event_id,
              seatIds: activeHold.seat_ids,
              expiresAt: activeHold.expires_at.toISOString(),
              fromWaitlist: activeHold.from_waitlist_entry_id !== null, // an offer
            },
      bookings: bookings.map((booking) => ({
        bookingId: booking.id,
        eventId: booking.event_id,
        seatIds: booking.seat_ids,
        createdAt: booking.created_at.toISOString(),
      })),
      waitlist: waitlist.map((entry) => ({
        entryId: entry.id,
        eventId: entry.event_id,
        section: entry.section,
        count: entry.seat_count,
        status: entry.status,
        position: entry.position,
      })),
      serverTime: serverTime.toISOString(),
    };
  }
}
