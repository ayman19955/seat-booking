import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from './api-error';

// Runs before every method of a controller marked @UseGuards(UserIdGuard), like Laravel middleware.
// There is no login: X-User-Id names the user, and it must be 1–50 characters.
// The value is used exactly as sent (not trimmed, case-sensitive).
@Injectable()
export class UserIdGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const userId = request.headers['x-user-id'];

    if (typeof userId !== 'string' || userId.length === 0) {
      throw new ApiError(
        400,
        'INVALID_REQUEST',
        'The X-User-Id header is required',
      );
    }
    if (userId.length > 50) {
      throw new ApiError(
        400,
        'INVALID_REQUEST',
        'The X-User-Id header must be at most 50 characters',
      );
    }
    return true;
  }
}
