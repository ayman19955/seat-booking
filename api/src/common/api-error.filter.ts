import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiError, errorBody } from './api-error';

// Turns every thrown error into our JSON error body, like Laravel's Handler::render().
// Registered once for the whole app in main.ts (app.useGlobalFilters).
// @Catch() with no argument means: catch everything, not only one error class.
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    // Our own errors: status, headers and body exactly as thrown.
    if (exception instanceof ApiError) {
      response
        .status(exception.status)
        .set(exception.headers)
        .json(errorBody(exception.code, exception.message, exception.extra));
      return;
    }

    // Nest's own errors, for example the 404 for a route that doesn't exist ("Cannot GET /x").
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        this.logger.error(exception.message, exception.stack);
      }
      response
        .status(status)
        .json(errorBody(codeForStatus(status), exception.message));
      return;
    }

    // Anything else is a bug or an outage (a failed query, a lost connection).
    // Log the details, but don't send them to the client.
    this.logger.error(
      'Unhandled error',
      exception instanceof Error ? exception.stack : String(exception),
    );
    response
      .status(500)
      .json(errorBody('INTERNAL_ERROR', 'Internal server error'));
  }
}

// 400 and 404 use the codes from TASK's list; any other status gets the name
// of Nest's HttpStatus enum, for example 413 → PAYLOAD_TOO_LARGE.
function codeForStatus(status: number): string {
  if (status === 400) {
    return 'INVALID_REQUEST';
  }
  if (status === 404) {
    return 'NOT_FOUND';
  }
  return HttpStatus[status] ?? `HTTP_${status}`;
}
