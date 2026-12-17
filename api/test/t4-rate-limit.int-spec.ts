import { randomUUID } from 'node:crypto';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';

// T4 (R8): one user sends 15 hold requests at the same moment, through nginx,
// so they are spread over both API instances. The limit is counted in the one
// shared Redis, so exactly 10 get through and 5 get 429, whichever instance answers.
let eventId: string;
const runId = randomUUID().slice(0, 8);

beforeAll(async () => {
  eventId = await createTestEvent();
});

afterAll(async () => {
  await db.end();
});

it('T4: one user, 15 hold requests at once over both instances → exactly 10 accepted, 5 × 429 with Retry-After', async () => {
  const userId = `t4-${runId}`;
  // 15 different seats (A-1-1 … A-1-10, A-2-1 … A-2-5), so no request fails on a taken seat.
  const seatIds = Array.from(
    { length: 15 },
    (_, n) => `A-${Math.floor(n / 10) + 1}-${(n % 10) + 1}`,
  );

  // All 15 requests start before any answer comes back.
  const responses = await Promise.all(
    seatIds.map((seatId) =>
      call('POST', `/events/${eventId}/holds`, {
        userId,
        body: { seatIds: [seatId] },
      }),
    ),
  );

  // For example: {"api-1":{"201":1,"409":4,"429":3},"api-2":{"409":5,"429":2}}
  const byInstance: Record<string, Record<string, number>> = {};
  for (const response of responses) {
    const instance = response.headers.get('x-instance') ?? 'none';
    byInstance[instance] ??= {};
    const status = String(response.status);
    byInstance[instance][status] = (byInstance[instance][status] ?? 0) + 1;
  }
  console.log(`T4: status per instance ${JSON.stringify(byInstance)}`);

  // "Accepted" means not rate limited. Of those, the first hold wins (201) and the
  // other 9 meet R2: one active hold per user.
  const limited = responses.filter((r) => r.status === 429);
  const accepted = responses.filter((r) => r.status !== 429);
  expect(limited).toHaveLength(5);
  expect(accepted).toHaveLength(10);
  expect(accepted.filter((r) => r.status === 201)).toHaveLength(1);
  for (const response of accepted.filter((r) => r.status !== 201)) {
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('ACTIVE_HOLD_EXISTS');
  }

  // Each 429: our error format, and a Retry-After header in whole seconds that matches the body.
  for (const response of limited) {
    expect(response.body).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: expect.any(String),
        retryAfterSeconds: expect.any(Number),
      },
    });
    const seconds = response.body.error.retryAfterSeconds;
    expect(Number.isInteger(seconds)).toBe(true);
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(response.headers.get('retry-after')).toBe(String(seconds));
  }

  // Both instances answered, and still only 10 got through in total.
  expect(Object.keys(byInstance).sort()).toEqual(['api-1', 'api-2']);

  // In the database: exactly one hold for this user.
  const holds = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM holds WHERE event_id = $1 AND user_id = $2`,
    [eventId, userId],
  );
  expect(holds.rows[0].count).toBe(1);

  // The limit is per user: someone else in the same second is not limited.
  const other = await call('POST', `/events/${eventId}/holds`, {
    userId: `t4-${runId}-other`,
    body: { seatIds: ['B-1-1'] },
  });
  expect(other.status).toBe(201);

  expect(await findInvariantViolations(eventId)).toEqual([]);
});
