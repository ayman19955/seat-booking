import { randomUUID } from 'node:crypto';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';
import { waitFor } from './support/wait-for';

// One fresh event for this file. Each test uses its own seats and its own users,
// so the tests don't affect each other and the file can run again and again.
let eventId: string;

// Unique per run, so users never collide with an earlier run (or, from Part 5, its rate limit).
const runId = randomUUID().slice(0, 8);
const user = (name: string) => `${name}-${runId}`;

beforeAll(async () => {
  eventId = await createTestEvent();
});

afterAll(async () => {
  await db.end();
});

function hold(userId: string, seatIds: unknown) {
  return call('POST', `/events/${eventId}/holds`, {
    userId,
    body: { seatIds },
  });
}

// The status of one seat as `viewer` sees it in GET /events/:eventId/seats.
async function seatStatus(seatId: string, viewer: string): Promise<string> {
  const response = await call('GET', `/events/${eventId}/seats`, {
    userId: viewer,
  });
  return response.body.find(
    (seat: { seatId: string }) => seat.seatId === seatId,
  ).status;
}

async function holdsOfUser(userId: string): Promise<number> {
  const result = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM holds WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0].count;
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('POST /events/:eventId/holds', () => {
  it('201 with the hold; expires exactly 10 minutes after it was created (database clock)', async () => {
    const alice = user('alice');

    const response = await hold(alice, ['A-1-2', 'A-1-1']);

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      holdId: expect.stringMatching(uuidPattern),
      seatIds: ['A-1-2', 'A-1-1'], // the order the client sent
      status: 'active',
      expiresAt: expect.any(String),
    });

    const row = await db.query<{
      exactly_10_minutes: boolean;
      expires_at: Date;
    }>(
      `SELECT expires_at - created_at = interval '10 minutes' AS exactly_10_minutes, expires_at
       FROM holds WHERE id = $1`,
      [response.body.holdId],
    );
    expect(row.rows[0].exactly_10_minutes).toBe(true);
    expect(response.body.expiresAt).toBe(row.rows[0].expires_at.toISOString());

    const me = await call('GET', '/me', { userId: alice });
    expect(me.status).toBe(200);
    expect(me.body).toEqual({
      activeHold: {
        holdId: response.body.holdId,
        eventId,
        seatIds: ['A-1-2', 'A-1-1'],
        expiresAt: response.body.expiresAt,
        fromWaitlist: false,
      },
      bookings: [],
      waitlist: [],
      serverTime: expect.any(String),
    });
  });

  it.each([
    ['no seats', { seatIds: [] }],
    [
      '7 seats',
      {
        seatIds: [
          'A-2-1',
          'A-2-2',
          'A-2-3',
          'A-2-4',
          'A-2-5',
          'A-2-6',
          'A-2-7',
        ],
      },
    ],
    ['duplicate ids', { seatIds: ['A-2-1', 'A-2-1'] }],
    ['an unknown id', { seatIds: ['A-2-1', 'Z-1-1'] }],
    ['seatIds not an array', { seatIds: 'A-2-1' }],
    ['malformed JSON', '{"seatIds": ['],
  ])('400 INVALID_REQUEST for %s, and nothing is held', async (name, body) => {
    const userId = user(`bad-${name.replaceAll(' ', '-')}`);

    const response = await call('POST', `/events/${eventId}/holds`, {
      userId,
      body,
    });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: { code: 'INVALID_REQUEST', message: expect.any(String) },
    });
    expect(await holdsOfUser(userId)).toBe(0);
    expect(await seatStatus('A-2-1', userId)).toBe('free');
  });

  it('names the unknown seat ids in the message', async () => {
    const response = await hold(user('unknown'), ['A-2-1', 'Z-1-1']);

    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('Unknown seat ids: Z-1-1');
  });

  it('404 EVENT_NOT_FOUND for an unknown event', async () => {
    const response = await call('POST', '/events/no-such-event/holds', {
      userId: user('lost'),
      body: { seatIds: ['A-1-1'] },
    });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'EVENT_NOT_FOUND', message: expect.any(String) },
    });
  });

  it('R3: [free seat, taken seat] → 409 listing only the taken seat; the free seat stays free', async () => {
    const first = user('r3-first');
    const second = user('r3-second');
    expect((await hold(first, ['B-1-2'])).status).toBe(201);

    const response = await hold(second, ['B-1-1', 'B-1-2']);

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: {
        code: 'SEAT_UNAVAILABLE',
        message: 'Seat B-1-2 is not free',
        unavailable: ['B-1-2'],
      },
    });
    expect(await seatStatus('B-1-1', second)).toBe('free');
    expect(await holdsOfUser(second)).toBe(0);
  });

  it('R2: a second hold while one is active → 409 ACTIVE_HOLD_EXISTS', async () => {
    const userId = user('twice');
    expect((await hold(userId, ['B-2-1'])).status).toBe(201);

    const response = await hold(userId, ['B-2-2']);

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: { code: 'ACTIVE_HOLD_EXISTS', message: expect.any(String) },
    });
    expect(await seatStatus('B-2-2', userId)).toBe('free');
  });

  it('a held seat is "mine" for its owner and "held" for everyone else', async () => {
    const owner = user('owner');
    expect((await hold(owner, ['B-3-1'])).status).toBe(201);

    expect(await seatStatus('B-3-1', owner)).toBe('mine');
    expect(await seatStatus('B-3-1', user('someone-else'))).toBe('held');
  });
});

describe('POST /holds/:holdId/confirm', () => {
  it('200 with the booking; seats become booked and /me lists them; confirming again → 409 HOLD_NOT_ACTIVE', async () => {
    const buyer = user('buyer');
    const created = await hold(buyer, ['C-1-2', 'C-1-1']);
    const holdId = created.body.holdId;

    const response = await call('POST', `/holds/${holdId}/confirm`, {
      userId: buyer,
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      bookingId: expect.stringMatching(uuidPattern),
      seatIds: ['C-1-2', 'C-1-1'],
    });
    expect(await seatStatus('C-1-1', buyer)).toBe('booked');
    expect(await seatStatus('C-1-2', user('someone-else'))).toBe('booked');

    const me = await call('GET', '/me', { userId: buyer });
    expect(me.body.activeHold).toBeNull();
    expect(me.body.bookings).toEqual([
      {
        bookingId: response.body.bookingId,
        eventId,
        seatIds: ['C-1-2', 'C-1-1'],
        createdAt: expect.any(String),
      },
    ]);

    const again = await call('POST', `/holds/${holdId}/confirm`, {
      userId: buyer,
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('HOLD_NOT_ACTIVE');
  });

  it("confirming or cancelling someone else's hold → 404 HOLD_NOT_FOUND, and the hold stays active", async () => {
    const owner = user('c-owner');
    const created = await hold(owner, ['C-2-1']);
    const holdId = created.body.holdId;

    const confirm = await call('POST', `/holds/${holdId}/confirm`, {
      userId: user('intruder'),
    });
    const cancel = await call('DELETE', `/holds/${holdId}`, {
      userId: user('intruder'),
    });

    expect(confirm.status).toBe(404);
    expect(confirm.body.error.code).toBe('HOLD_NOT_FOUND');
    expect(cancel.status).toBe(404);
    expect(cancel.body.error.code).toBe('HOLD_NOT_FOUND');
    expect(await seatStatus('C-2-1', owner)).toBe('mine');
  });

  it.each([
    ['a non-UUID id', 'not-a-uuid'],
    ['an unknown UUID', randomUUID()],
  ])('404 HOLD_NOT_FOUND for %s (confirm and cancel)', async (name, holdId) => {
    const confirm = await call('POST', `/holds/${holdId}/confirm`, {
      userId: user('nobody'),
    });
    const cancel = await call('DELETE', `/holds/${holdId}`, {
      userId: user('nobody'),
    });

    expect(confirm.status).toBe(404);
    expect(confirm.body.error.code).toBe('HOLD_NOT_FOUND');
    expect(cancel.status).toBe(404);
    expect(cancel.body.error.code).toBe('HOLD_NOT_FOUND');
  });
});

describe('DELETE /holds/:holdId', () => {
  it('204 and the seats are released at once (back on sale once the waitlist had its turn); cancelling again → 409 HOLD_NOT_ACTIVE', async () => {
    const userId = user('canceller');
    const created = await hold(userId, ['C-3-1', 'C-3-2']);
    const holdId = created.body.holdId;

    const response = await call('DELETE', `/holds/${holdId}`, { userId });

    expect(response.status).toBe(204);
    expect(response.text).toBe('');

    // The release job was written in the same transaction as the cancel,
    // so it is there as soon as the 204 arrives.
    const releases = await db.query(
      `SELECT section, reason FROM seat_releases WHERE hold_id = $1`,
      [holdId],
    );
    expect(releases.rows).toEqual([{ section: 'C', reason: 'cancelled' }]);

    // Nobody waits in section C, so the waitlist worker puts the seats back on sale.
    await waitFor(
      async () =>
        (await seatStatus('C-3-1', userId)) === 'free' &&
        (await seatStatus('C-3-2', userId)) === 'free',
      { timeoutMs: 3000, message: 'the cancelled seats are free again' },
    );

    const again = await call('DELETE', `/holds/${holdId}`, { userId });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('HOLD_NOT_ACTIVE');

    // The hold no longer blocks R2: the user can hold again.
    expect((await hold(userId, ['C-3-3'])).status).toBe(201);
  });
});

describe('a hold past its expiry time', () => {
  it('confirm → 409 HOLD_EXPIRED, cancel → 409 HOLD_NOT_ACTIVE, /me no longer shows it', async () => {
    const userId = user('late');
    const created = await hold(userId, ['D-1-1']);
    const holdId = created.body.holdId;
    // Instead of waiting 10 minutes: move the expiry into the past.
    await db.query(
      `UPDATE holds SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1`,
      [holdId],
    );

    const confirm = await call('POST', `/holds/${holdId}/confirm`, { userId });
    const cancel = await call('DELETE', `/holds/${holdId}`, { userId });
    const me = await call('GET', '/me', { userId });

    expect(confirm.status).toBe(409);
    expect(confirm.body.error.code).toBe('HOLD_EXPIRED');
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe('HOLD_NOT_ACTIVE');
    expect(me.body.activeHold).toBeNull();
  });
});

describe('deadlock check', () => {
  it('100 users each want 2 random seats out of 8, all at once: no 500s, no seat held twice', async () => {
    const seats = [
      'E-10-1',
      'E-10-2',
      'E-10-3',
      'E-10-4',
      'E-10-5',
      'E-10-6',
      'E-10-7',
      'E-10-8',
    ];
    // Each user asks for two different seats, in random order, so without a fixed
    // lock order two requests would often lock the same seats in opposite order.
    const requests = Array.from({ length: 100 }, (_, n) => {
      const shuffled = [...seats].sort(() => Math.random() - 0.5);
      return { userId: user(`dl-${n}`), seatIds: shuffled.slice(0, 2) };
    });

    const responses = await Promise.all(
      requests.map((request) => hold(request.userId, request.seatIds)),
    );

    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((s) => s !== 201 && s !== 409)).toEqual([]);
    for (const response of responses.filter((r) => r.status === 409)) {
      expect(response.body.error.code).toBe('SEAT_UNAVAILABLE');
    }
    const winners = statuses.filter((s) => s === 201).length;
    expect(winners).toBeGreaterThanOrEqual(1);

    const held = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM seats
       WHERE event_id = $1 AND seat_id = ANY($2::text[]) AND hold_id IS NOT NULL`,
      [eventId, seats],
    );
    expect(held.rows[0].count).toBe(winners * 2);

    // Last test of the file: checks the whole event, after every test above.
    expect(await findInvariantViolations(eventId)).toEqual([]);
  });
});
