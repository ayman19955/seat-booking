import { z } from 'zod';

// The body of POST /events/:eventId/waitlist, like a Laravel FormRequest's rules.
// Whether the section exists in the event is checked later, in the database (→ 400 too).
export const joinWaitlistBody = z.object(
  {
    section: z.string('section must be a string, for example "B"'),
    count: z
      .number('count must be a number')
      .int('count must be a whole number')
      .min(1, 'count must be at least 1')
      .max(6, 'count can be at most 6'),
  },
  'The body must be a JSON object like {"section": "B", "count": 2}',
);
