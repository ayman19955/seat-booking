import { Controller, Get, Headers, UseGuards } from '@nestjs/common';
import { UserIdGuard } from '../common/user-id.guard';
import { MeService } from './me.service';

// HTTP only: the X-User-Id guard and the response body.
@Controller()
@UseGuards(UserIdGuard)
export class MeController {
  constructor(private readonly meService: MeService) {}

  // GET /me → { activeHold, bookings, serverTime }
  @Get('me')
  async getMe(@Headers('x-user-id') userId: string) {
    const { activeHold, bookings, serverTime } =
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
            },
      bookings: bookings.map((booking) => ({
        bookingId: booking.id,
        eventId: booking.event_id,
        seatIds: booking.seat_ids,
        createdAt: booking.created_at.toISOString(),
      })),
      serverTime: serverTime.toISOString(),
    };
  }
}
