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
import { joinWaitlistBody } from './waitlist.schemas';
import { WaitlistService } from './waitlist.service';

// HTTP only: the X-User-Id guard, validation, status codes and the response body.
// The checks and business errors are in WaitlistService.
@Controller()
@UseGuards(UserIdGuard)
export class WaitlistController {
  constructor(private readonly waitlistService: WaitlistService) {}

  // POST /events/:eventId/waitlist  { section, count } → 201 { entryId, section, count, status, position }
  @Post('events/:eventId/waitlist')
  @HttpCode(201)
  async joinWaitlist(
    @Param('eventId') eventId: string,
    @Headers('x-user-id') userId: string, // already checked by UserIdGuard
    @Body() body: unknown,
  ) {
    const parsed = joinWaitlistBody.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        'INVALID_REQUEST',
        parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    const entry = await this.waitlistService.joinWaitlist(
      eventId,
      userId,
      parsed.data.section,
      parsed.data.count,
    );
    return {
      entryId: entry.id,
      section: entry.section,
      count: entry.count,
      status: 'waiting',
      position: entry.position,
    };
  }

  // DELETE /waitlist/:entryId → 204, no body
  @Delete('waitlist/:entryId')
  @HttpCode(204)
  async leaveWaitlist(
    @Param('entryId') entryId: string,
    @Headers('x-user-id') userId: string,
  ): Promise<void> {
    await this.waitlistService.leaveWaitlist(entryId, userId);
  }
}
