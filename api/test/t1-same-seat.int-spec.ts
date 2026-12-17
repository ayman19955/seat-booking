import { randomUUID } from 'node:crypto';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';

// T1 (R1): 200 different users ask for the same seat at the same moment,
// through nginx, so the requests are spread over both API instances.
let eventId: string;
const runId = randomUUID().slice(0, 8);

beforeAll(async () => {
  eventId = await createTestEvent();
});

afterAll(async () => {
  await db.end();
});

it('T1: 200 users, one seat → exactly one 201, the other 199 get 409', async () => {
  const users = Array.from({ length: 200 }, (_, n) => `t1-${runId}-${n}`);

  // All 200 requests start before any answer comes back.
  const responses = await Promise.all(
    users.map((userId) =>
      call('POST', `/events/${eventId}/holds`, {
        userId,
        body: { seatIds: ['C-5-5'] },
      }),
    ),
  );

  const created = responses.filter((r) => r.status === 201);
  const rejected = responses.filter((r) => r.status === 409);
  const byStatus = countBy(responses.map((r) => String(r.status)));
  const byInstance = countBy(responses.map((r) => r.headers.get('x-instance')));
  console.log(
    `T1: status ${JSON.stringify(byStatus)}, answered by ${JSON.stringify(byInstance)}`,
  );

  expect(created).toHaveLength(1);
  expect(rejected).toHaveLength(199);
  for (const response of rejected) {
    expect(response.body).toEqual({
      error: {
        code: 'SEAT_UNAVAILABLE',
        message: 'Seat C-5-5 is not free',
        unavailable: ['C-5-5'],
      },
    });
  }
  expect(Object.keys(byInstance).sort()).toEqual(['api-1', 'api-2']);

  // In the database: the seat belongs to the winner's hold, and it is the only active hold.
  const winnerHoldId = created[0].body.holdId;
  const seat = await db.query<{ hold_id: string | null }>(
    `SELECT hold_id FROM seats WHERE event_id = $1 AND seat_id = 'C-5-5'`,
    [eventId],
  );
  expect(seat.rows[0].hold_id).toBe(winnerHoldId);

  const activeHolds = await db.query<{ id: string }>(
    `SELECT id FROM holds WHERE event_id = $1 AND status = 'active'`,
    [eventId],
  );
  expect(activeHolds.rows.map((row) => row.id)).toEqual([winnerHoldId]);

  expect(await findInvariantViolations(eventId)).toEqual([]);
});

function countBy(values: (string | null)[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = value ?? 'none';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
