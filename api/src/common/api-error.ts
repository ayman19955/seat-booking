// An error the API answers on purpose, like Laravel's abort(404) with a code.
// Services and guards throw it; ApiErrorFilter turns it into the HTTP response.
//
//   throw new ApiError(404, 'EVENT_NOT_FOUND', 'Event x not found');
//   throw new ApiError(409, 'SEAT_UNAVAILABLE', 'Seat B-4-7 is not free', { unavailable: ['B-4-7'] });
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    // Extra fields inside "error", next to code and message (for example "unavailable").
    readonly extra: Record<string, unknown> = {},
    // Extra response headers (for example Retry-After on a 429).
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// The one shape of every error body: { "error": { "code", "message", ...extra } }.
export function errorBody(
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
) {
  return { error: { code, message, ...extra } };
}
