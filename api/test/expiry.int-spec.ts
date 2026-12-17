import { randomUUID } from 'node:crypto';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';
import { waitFor } from './support/wait-for';

// The real worker processes (worker-1, worker-2) expire due holds and release their seats;
// with nobody on the waitlist, the seats go back on sale.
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

type ReleaseRow = {
  hold_id: string;
  section: string;
  reason: string;
  processed: boolean;
  offers_made: number | null;
};

async function readReleases(holdIds: string[]): Promise<ReleaseRow[]> {
  const result = await db.query<ReleaseRow>(
    `SELECT hold_id, section, reason, processed_at IS NOT NULL AS processed, offers_made
     FROM seat_releases WHERE hold_id = ANY($1::uuid[]) ORDER BY section`,
    [holdIds],
  );
  return result.rows;
}

it('two holds due at the same moment: the workers expire each one once and release its seats once; a hold not yet due stays active', async () => {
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

  // The status change and the release happen in one transaction, so once a hold is
  // expired its release job (one per section) already exists.
  expect(
    (await readReleases([first, second])).map((row) => [
      row.hold_id,
      row.section,
      row.reason,
    ]),
  ).toEqual([
    [first, 'A', 'expired'],
    [second, 'B', 'expired'],
  ]);

  // Nobody waits in sections A or B, so the waitlist worker puts the seats back on sale.
  await waitFor(
    async () => {
      const statuses = await seatStatuses(user('viewer'));
      return ['A-1-1', 'A-1-2', 'B-1-1'].every(
        (seatId) => statuses.get(seatId) === 'free',
      );
    },
    { timeoutMs: 3000, message: 'the expired seats are free again' },
  );
  const statuses = await seatStatuses(user('viewer'));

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

  // Each hold was released exactly once: one processed job per hold and section, no offers.
  expect(await readReleases([first, second])).toEqual([
    {
      hold_id: first,
      section: 'A',
      reason: 'expired',
      processed: true,
      offers_made: 0,
    },
    {
      hold_id: second,
      section: 'B',
      reason: 'expired',
      processed: true,
      offers_made: 0,
    },
  ]);

  // R4: a hold that hasn't reached its expiry time is left alone.
  const [notDueRow] = await readHolds([notDue]);
  expect(notDueRow.status).toBe('active');
  expect(notDueRow.ended_at).toBeNull();
  expect(statuses.get('C-1-1')).toBe('held');

  expect(await findInvariantViolations(eventId)).toEqual([]);
});
