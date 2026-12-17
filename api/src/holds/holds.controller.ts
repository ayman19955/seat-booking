import {
  Body,
  Controller,
  Delete,
  Headers,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiError } from '../common/api-error';
import { UserIdGuard } from '../common/user-id.guard';
import { HoldRateLimiter } from './hold-rate-limiter';
import { holdConfirmedBody, holdCreatedBody } from './holds.responses';
import { createHoldBody } from './holds.schemas';
import { HoldsService } from './holds.service';

// HTTP only: the X-User-Id guard, the rate-limit check, validation, status codes
// and the response bodies. The transactions and business errors are in HoldsService.
@Controller()
@UseGuards(UserIdGuard)
export class HoldsController {
  constructor(
    private readonly holdsService: HoldsService,
    private readonly rateLimiter: HoldRateLimiter,
  ) {}

  // POST /events/:eventId/holds  { seatIds } → 201 { holdId, seatIds, status, expiresAt }
  @Post('events/:eventId/holds')
  @HttpCode(201)
  async createHold(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string, // already checked by UserIdGuard
    @Body() body: unknown,
  ) {
    // R8, like Laravel's `throttle` middleware: first, so every hold request counts,
    // even an invalid one. Throws 429 RATE_LIMITED (with Retry-After) over the limit.
    await this.rateLimiter.check(userId);

    const parsed = createHoldBody.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        'INVALID_REQUEST',
        parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    const hold = await this.holdsService.createHold(
      eventId,
      userId,
      parsed.data.seatIds,
    );
    return holdCreatedBody(hold);
  }

  // POST /holds/:holdId/confirm → 200 { bookingId, seatIds }
  // A POST answers 201 by default in Nest; TASK says 200 here.
  @Post('holds/:holdId/confirm')
  @HttpCode(200)
  async confirmHold(
    @Param('holdId') holdId: string,
    @Headers('x-user-id') userId: string,
  ) {
    const booking = await this.holdsService.confirmHold(holdId, userId);
    return holdConfirmedBody(booking);
  }

  // DELETE /holds/:holdId → 204, no body
  @Delete('holds/:holdId')
  @HttpCode(204)
  async cancelHold(
    @Param('holdId') holdId: string,
    @Headers('x-user-id') userId: string,
  ): Promise<void> {
    await this.holdsService.cancelHold(holdId, userId);
  }
}
