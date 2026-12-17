import { randomUUID } from 'node:crypto';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';
import { waitFor } from './support/wait-for';

// The real worker processes (worker-1, worker-2) expire due holds and free their seats.
// This test only moves expires_at and watches; it never runs the expiry itself.
let eventId: string;
const runId = randomUUID().slice(0, 8);
const user = (name: string) => `${name}-${runId}`;

beforeAll(async () => {
  eventId = await createTestEvent();
});

afterAll(async () => {
  await db.end();
});

async function hold(userId: string, seatIds: string[]): Promise<string> {
  const response = await call('POST', `/events/${eventId}/holds`, {
    userId,
    body: { seatIds },
  });
  expect(response.status).toBe(201);
  return response.body.holdId;
}

type HoldRow = {
  id: string;
  status: string;
  expires_at: Date;
  ended_at: Date | null;
};

async function readHolds(holdIds: string[]): Promise<HoldRow[]> {
  const result = await db.query<HoldRow>(
    `SELECT id, status, expires_at, ended_at FROM holds
     WHERE id = ANY($1::uuid[]) ORDER BY id`,
    [holdIds],
  );
  return result.rows;
}

// Every seat's status as `viewer` sees it in GET /events/:eventId/seats.
async function seatStatuses(viewer: string): Promise<Map<string, string>> {
  const response = await call('GET', `/events/${eventId}/seats`, {
    userId: viewer,
  });
  return new Map(
    response.body.map((seat: { seatId: string; status: string }) => [
      seat.seatId,
      seat.status,
    ]),
  );
}

it('two holds due at the same moment: the workers expire each one once and free its seats; a hold not yet due stays active', async () => {
  const first = await hold(user('first'), ['A-1-1', 'A-1-2']);
  const second = await hold(user('second'), ['B-1-1']);
  const notDue = await hold(user('not-due'), ['C-1-1']);

  // Instead of waiting 10 minutes: both holds reached their expiry time a second ago.
  await db.query(
    `UPDATE holds SET expires_at = clock_timestamp() - interval '1 second'
     WHERE id = ANY($1::uuid[])`,
    [[first, second]],
  );

  await waitFor(
    async () =>
      (await readHolds([first, second])).every(
        (row) => row.status === 'expired',
      ),
    { timeoutMs: 3000, message: 'both due holds expired by the workers' },
  );

  // The status change and the release happen in one transaction,
  // so once the hold is expired its seats are already free.
  const statuses = await seatStatuses(user('viewer'));
  expect(statuses.get('A-1-1')).toBe('free');
  expect(statuses.get('A-1-2')).toBe('free');
  expect(statuses.get('B-1-1')).toBe('free');

  // ended_at is set, not before the expiry time...
  const atExpiry = await readHolds([first, second]);
  for (const row of atExpiry) {
    expect(row.ended_at).not.toBeNull();
    expect(row.ended_at!.getTime()).toBeGreaterThanOrEqual(
      row.expires_at.getTime(),
    );
  }
  // ...and it stays the same over three more worker rounds (500 ms each).
  // A second expiry of the same hold would overwrite it.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(await readHolds([first, second])).toEqual(atExpiry);

  // R4: a hold that hasn't reached its expiry time is left alone.
  const [notDueRow] = await readHolds([notDue]);
  expect(notDueRow.status).toBe('active');
  expect(notDueRow.ended_at).toBeNull();
  expect(statuses.get('C-1-1')).toBe('held');

  expect(await findInvariantViolations(eventId)).toEqual([]);
});
