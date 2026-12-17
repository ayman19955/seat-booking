import { z } from 'zod';

// The body of POST /events/:eventId/holds, like a Laravel FormRequest's rules.
// Whether each seat id exists is checked later, in the database (unknown ids → 400 too).
export const createHoldBody = z.object(
  {
    seatIds: z
      .array(
        z.string('Each seat id must be a string'),
        'seatIds must be an array of seat ids',
      )
      .min(1, 'seatIds must contain at least 1 seat')
      .max(6, 'seatIds can contain at most 6 seats')
      .refine(
        (seatIds) => new Set(seatIds).size === seatIds.length,
        'seatIds must not contain the same seat twice',
      ),
  },
  'The body must be a JSON object like {"seatIds": ["B-4-7"]}',
);
