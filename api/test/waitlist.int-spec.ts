import { randomUUID } from 'node:crypto';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';
import { waitFor } from './support/wait-for';

// R7: the waitlist API, and the offers the real worker processes (worker-1, worker-2) make
// when seats are released. Each offer test makes its own event: a waiting entry left in
// a section by one test would otherwise receive the seats another test releases there.
const runId = randomUUID().slice(0, 8);
const user = (name: string) => `${name}-${runId}`;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

afterAll(async () => {
  await db.end();
});

function join(eventId: string, userId: string, section: string, count: number) {
  return call('POST', `/events/${eventId}/waitlist`, {
    userId,
    body: { section, count },
  });
}

async function hold(
  eventId: string,
  userId: string,
  seatIds: string[],
): Promise<string> {
  const response = await call('POST', `/events/${eventId}/holds`, {
    userId,
    body: { seatIds },
  });
  expect(response.status).toBe(201);
  return response.body.holdId;
}

async function cancel(holdId: string, userId: string): Promise<void> {
  const response = await call('DELETE', `/holds/${holdId}`, { userId });
  expect(response.status).toBe(204);
}

async function me(userId: string) {
  const response = await call('GET', '/me', { userId });
  expect(response.status).toBe(200);
  return response.body;
}

// The status of one seat as `viewer` sees it in GET /events/:eventId/seats.
async function seatStatus(
  eventId: string,
  seatId: string,
  viewer: string,
): Promise<string> {
  const response = await call('GET', `/events/${eventId}/seats`, {
    userId: viewer,
  });
  return response.body.find(
    (seat: { seatId: string }) => seat.seatId === seatId,
  ).status;
}

// The release jobs written when this hold was released (one per section).
async function releasesOf(holdId: string) {
  const result = await db.query(
    `SELECT section, reason, processed_at IS NOT NULL AS processed, offers_made
     FROM seat_releases WHERE hold_id = $1 ORDER BY section`,
    [holdId],
  );
  return result.rows;
}

// Books every seat of `section` except `keepFree`, through the API: filler users each
// hold up to 6 seats and confirm them. Afterwards only `keepFree` is free in that
// section, so the test decides how many seats the waitlist worker can offer
// (R7 counts every free seat in the section, not only the released ones).
async function bookSectionExcept(
  eventId: string,
  section: string,
  keepFree: string[],
  label: string,
): Promise<void> {
  const seatIds: string[] = [];
  for (let row = 1; row <= 10; row++) {
    for (let seat = 1; seat <= 10; seat++) {
      const seatId = `${section}-${row}-${seat}`;
      if (!keepFree.includes(seatId)) {
        seatIds.push(seatId);
      }
    }
  }
  const groups: string[][] = [];
  for (let i = 0; i < seatIds.length; i += 6) {
    groups.push(seatIds.slice(i, i + 6));
  }
  await Promise.all(
    groups.map(async (group, n) => {
      const filler = user(`${label}-fill-${n}`);
      const holdId = await hold(eventId, filler, group);
      const confirmed = await call('POST', `/holds/${holdId}/confirm`, {
        userId: filler,
      });
      expect(confirmed.status).toBe(200);
    }),
  );
}

describe('POST /events/:eventId/waitlist and DELETE /waitlist/:entryId', () => {
  // Nobody releases seats in this event, so these entries never get offers.
  let eventId: string;

  beforeAll(async () => {
    eventId = await createTestEvent();
  });

  it('join → 201 at position 1; a second user → position 2; joining again → 409 ALREADY_ON_WAITLIST; /me lists the entry', async () => {
    const first = user('join-first');
    const second = user('join-second');

    const joined = await join(eventId, first, 'B', 2);
    expect(joined.status).toBe(201);
    expect(joined.body).toEqual({
      entryId: expect.stringMatching(uuidPattern),
      section: 'B',
      count: 2,
      status: 'waiting',
      position: 1,
    });

    const behind = await join(eventId, second, 'B', 1);
    expect(behind.status).toBe(201);
    expect(behind.body.position).toBe(2);

    const again = await join(eventId, first, 'B', 3);
    expect(again.status).toBe(409);
    expect(again.body).toEqual({
      error: { code: 'ALREADY_ON_WAITLIST', message: expect.any(String) },
    });

    expect((await me(first)).waitlist).toEqual([
      {
        entryId: joined.body.entryId,
        eventId,
        section: 'B',
        count: 2,
        status: 'waiting',
        position: 1,
      },
    ]);
  });

  it.each([
    ['a section the event does not have', { section: 'Z', count: 1 }],
    ['no section', { count: 1 }],
    ['count 0', { section: 'B', count: 0 }],
    ['count 7', { section: 'B', count: 7 }],
    ['a fractional count', { section: 'B', count: 2.5 }],
    ['count as a string', { section: 'B', count: '2' }],
    ['no count', { section: 'B' }],
  ])(
    '400 INVALID_REQUEST for %s, and no entry is created',
    async (name, body) => {
      const userId = user(`bad-${name.replaceAll(' ', '-')}`);

      const response = await call('POST', `/events/${eventId}/waitlist`, {
        userId,
        body,
      });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        error: { code: 'INVALID_REQUEST', message: expect.any(String) },
      });
      expect((await me(userId)).waitlist).toEqual([]);
    },
  );

  it('404 EVENT_NOT_FOUND for an unknown event', async () => {
    const response = await join('no-such-event', user('lost'), 'B', 1);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('EVENT_NOT_FOUND');
  });

  it("leaving: the next user moves up to position 1; leaving again → 204; someone else's entry or a malformed id → 404", async () => {
    const first = user('leave-first');
    const second = user('leave-second');
    const joined = await join(eventId, first, 'C', 1);
    expect((await join(eventId, second, 'C', 1)).body.position).toBe(2);
    const entryId = joined.body.entryId;

    const intruder = await call('DELETE', `/waitlist/${entryId}`, {
      userId: second,
    });
    expect(intruder.status).toBe(404);
    expect(intruder.body.error.code).toBe('WAITLIST_ENTRY_NOT_FOUND');
    const malformed = await call('DELETE', '/waitlist/not-a-uuid', {
      userId: first,
    });
    expect(malformed.status).toBe(404);
    expect(malformed.body.error.code).toBe('WAITLIST_ENTRY_NOT_FOUND');

    const left = await call('DELETE', `/waitlist/${entryId}`, {
      userId: first,
    });
    expect(left.status).toBe(204);
    expect(left.text).toBe('');
    expect((await me(first)).waitlist).toEqual([]); // cancelled entries aren't listed
    expect((await me(second)).waitlist[0].position).toBe(1);

    // Already cancelled: 204 and nothing changes.
    const again = await call('DELETE', `/waitlist/${entryId}`, {
      userId: first,
    });
    expect(again.status).toBe(204);
  });
});

describe('offers made by the waitlist worker', () => {
  it('A cancels 2 seats; W, waiting for 2, gets them as an offer within 3 s and can confirm it', async () => {
    const eventId = await createTestEvent();
    const a = user('flow-a');
    const w = user('flow-w');
    const holdId = await hold(eventId, a, ['A-1-1', 'A-1-2']);
    const joined = await join(eventId, w, 'A', 2);
    expect(joined.status).toBe(201);
    // Joining creates no offer by itself: only released seats do.
    expect((await me(w)).activeHold).toBeNull();

    await cancel(holdId, a);

    await waitFor(async () => (await me(w)).activeHold?.fromWaitlist === true, {
      timeoutMs: 3000,
      message: 'W got an offer',
    });
    const meW = await me(w);
    // The first two neighbours in the front row: the seats A released.
    expect(meW.activeHold).toEqual({
      holdId: expect.stringMatching(uuidPattern),
      eventId,
      seatIds: ['A-1-1', 'A-1-2'],
      expiresAt: expect.any(String),
      fromWaitlist: true,
    });
    expect(meW.waitlist).toEqual([
      {
        entryId: joined.body.entryId,
        eventId,
        section: 'A',
        count: 2,
        status: 'offered',
        position: null,
      },
    ]);
    expect(await seatStatus(eventId, 'A-1-1', w)).toBe('mine');
    expect(await seatStatus(eventId, 'A-1-1', a)).toBe('held');

    // An offer is a normal hold: W confirms it.
    const confirmed = await call(
      'POST',
      `/holds/${meW.activeHold.holdId}/confirm`,
      { userId: w },
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.seatIds).toEqual(['A-1-1', 'A-1-2']);
    expect(await seatStatus(eventId, 'A-1-2', a)).toBe('booked');

    expect(await releasesOf(holdId)).toEqual([
      { section: 'A', reason: 'cancelled', processed: true, offers_made: 1 },
    ]);
    expect(await findInvariantViolations(eventId)).toEqual([]);
  });

  it('first fit in join order: 4 seats free, entries for 3, 2 and 1 → offers to the 3 and the 1; the 2 keeps waiting at position 1', async () => {
    const eventId = await createTestEvent();
    const released = ['B-1-1', 'B-1-2', 'B-1-3', 'B-1-4'];
    await bookSectionExcept(eventId, 'B', released, 'ff');
    const u0 = user('ff-u0');
    const w3 = user('ff-w3');
    const w2 = user('ff-w2');
    const w1 = user('ff-w1');
    const holdId = await hold(eventId, u0, released); // section B is now full
    // One after the other, so the join order is certain.
    await join(eventId, w3, 'B', 3);
    const entry2 = await join(eventId, w2, 'B', 2);
    await join(eventId, w1, 'B', 1);

    await cancel(holdId, u0);

    await waitFor(async () => (await releasesOf(holdId))[0]?.processed, {
      timeoutMs: 3000,
      message: 'the release job was processed',
    });
    expect(await releasesOf(holdId)).toEqual([
      { section: 'B', reason: 'cancelled', processed: true, offers_made: 2 },
    ]);
    expect((await me(w3)).activeHold).toMatchObject({
      seatIds: ['B-1-1', 'B-1-2', 'B-1-3'],
      fromWaitlist: true,
    });
    expect((await me(w1)).activeHold).toMatchObject({
      seatIds: ['B-1-4'],
      fromWaitlist: true,
    });
    // 2 seats don't fit in the 1 left after the first offer.
    const meW2 = await me(w2);
    expect(meW2.activeHold).toBeNull();
    expect(meW2.waitlist).toEqual([
      {
        entryId: entry2.body.entryId,
        eventId,
        section: 'B',
        count: 2,
        status: 'waiting',
        position: 1,
      },
    ]);
    expect(await findInvariantViolations(eventId)).toEqual([]);
  });

  it('no entry fits: the released seats go back on sale and the entry keeps waiting', async () => {
    const eventId = await createTestEvent();
    const released = ['C-1-1', 'C-1-2'];
    await bookSectionExcept(eventId, 'C', released, 'nf');
    const u = user('nf-u');
    const w = user('nf-w');
    const holdId = await hold(eventId, u, released);
    await join(eventId, w, 'C', 3);

    await cancel(holdId, u);

    await waitFor(
      async () =>
        (await seatStatus(eventId, 'C-1-1', w)) === 'free' &&
        (await seatStatus(eventId, 'C-1-2', w)) === 'free',
      { timeoutMs: 3000, message: 'the released seats are free again' },
    );
    expect(await releasesOf(holdId)).toEqual([
      { section: 'C', reason: 'cancelled', processed: true, offers_made: 0 },
    ]);
    const meW = await me(w);
    expect(meW.activeHold).toBeNull();
    expect(meW.waitlist).toMatchObject([{ status: 'waiting', position: 1 }]);
    expect(await findInvariantViolations(eventId)).toEqual([]);
  });

  it('a user who already has an active hold is skipped and keeps their place; the next entry gets the offer', async () => {
    const eventId = await createTestEvent();
    const busy = user('skip-busy');
    const next = user('skip-next');
    const v = user('skip-v');
    const busyEntry = await join(eventId, busy, 'D', 1);
    await join(eventId, next, 'D', 1);
    const busyHold = await hold(eventId, busy, ['E-1-1']); // R2: no second active hold
    const vHold = await hold(eventId, v, ['D-5-5']);

    await cancel(vHold, v);

    await waitFor(
      async () => (await me(next)).activeHold?.fromWaitlist === true,
      { timeoutMs: 3000, message: 'the next entry got an offer' },
    );
    // Every free seat in D counts, so the offer is the front-most one.
    expect((await me(next)).activeHold).toMatchObject({
      seatIds: ['D-1-1'],
      fromWaitlist: true,
    });
    const meBusy = await me(busy);
    expect(meBusy.activeHold).toMatchObject({
      holdId: busyHold,
      fromWaitlist: false,
    });
    expect(meBusy.waitlist).toEqual([
      {
        entryId: busyEntry.body.entryId,
        eventId,
        section: 'D',
        count: 1,
        status: 'waiting',
        position: 1,
      },
    ]);
    expect(await releasesOf(vHold)).toEqual([
      { section: 'D', reason: 'cancelled', processed: true, offers_made: 1 },
    ]);
    expect(await findInvariantViolations(eventId)).toEqual([]);
  });

  it('an offer that expires goes to the next entry; the first entry stays offered and never gets a second offer', async () => {
    const eventId = await createTestEvent();
    const released = ['E-1-1', 'E-1-2'];
    await bookSectionExcept(eventId, 'E', released, 'oe');
    const a = user('oe-a');
    const w1 = user('oe-w1');
    const w2 = user('oe-w2');
    const holdId = await hold(eventId, a, released);
    const entry1 = await join(eventId, w1, 'E', 2);
    await join(eventId, w2, 'E', 2);

    await cancel(holdId, a);

    await waitFor(
      async () => (await me(w1)).activeHold?.fromWaitlist === true,
      { timeoutMs: 3000, message: 'W1 got an offer' },
    );
    const firstOffer = (await me(w1)).activeHold;
    expect(firstOffer.seatIds).toEqual(released);
    expect((await me(w2)).waitlist).toMatchObject([
      { status: 'waiting', position: 1 },
    ]);

    // W1 doesn't confirm. Instead of waiting 10 minutes: the offer reached its expiry time.
    await db.query(
      `UPDATE holds SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [firstOffer.holdId],
    );

    // The expiry worker expires it and releases the seats; the waitlist worker offers them to W2.
    await waitFor(
      async () => (await me(w2)).activeHold?.fromWaitlist === true,
      { timeoutMs: 5000, message: 'W2 got the seats of the expired offer' },
    );
    expect((await me(w2)).activeHold.seatIds).toEqual(released);

    // W1's entry stays offered, and it only ever got that one offer.
    const meW1 = await me(w1);
    expect(meW1.activeHold).toBeNull();
    expect(meW1.waitlist).toEqual([
      {
        entryId: entry1.body.entryId,
        eventId,
        section: 'E',
        count: 2,
        status: 'offered',
        position: null,
      },
    ]);
    const offersToW1 = await db.query(
      `SELECT id, status FROM holds WHERE from_waitlist_entry_id = $1`,
      [entry1.body.entryId],
    );
    expect(offersToW1.rows).toEqual([
      { id: firstOffer.holdId, status: 'expired' },
    ]);
    expect(await releasesOf(firstOffer.holdId)).toEqual([
      { section: 'E', reason: 'expired', processed: true, offers_made: 1 },
    ]);
    expect(await findInvariantViolations(eventId)).toEqual([]);
  });
});
