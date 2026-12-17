import { randomUUID } from 'node:crypto';
import { HoldsRepository } from '../src/holds/holds.repository';
import { expireOneHold } from '../src/worker/expire-one-hold';
import { db } from './support/db';
import { call } from './support/http';
import { findInvariantViolations } from './support/invariants';
import { createTestEvent } from './support/test-event';
import { waitFor } from './support/wait-for';

// T2 (R5): a confirm and an expiry race for the same hold, 50 times.
// The expiry is the worker's own expireOneHold(), called from this test so it runs at
// the same moment as the confirm. The two real workers are running too.
const RUNS = 50;

let eventId: string;
const runId = randomUUID().slice(0, 8);
const holdsRepository = new HoldsRepository();

beforeAll(async () => {
  eventId = await createTestEvent();
});

afterAll(async () => {
  await db.end();
});

type Outcome = 'confirm won' | 'expiry won';

it(`T2: confirm vs expiry, ${RUNS} races → each ends with exactly one consistent result`, async () => {
  const wins: Record<Outcome, number> = { 'confirm won': 0, 'expiry won': 0 };
  for (let run = 0; run < RUNS; run++) {
    wins[await race(run)]++;
  }

  console.log(
    `T2: confirm won ${wins['confirm won']}, expiry won ${wins['expiry won']}`,
  );
  expect(await findInvariantViolations(eventId)).toEqual([]);
});

async function race(run: number): Promise<Outcome> {
  const userId = `t2-${runId}-${run}`;
  const seatId = seatForRun(run);

  // 1. The user holds one seat.
  const created = await call('POST', `/events/${eventId}/holds`, {
    userId,
    body: { seatIds: [seatId] },
  });
  expect(created.status).toBe(201);
  const holdId: string = created.body.holdId;

  // 2. The hold reaches its expiry time 0–20 ms from now. The random delay puts the
  //    expiry time on both sides of the confirm's arrival, so both outcomes happen.
  const delayMs = Math.floor(Math.random() * 21);
  await db.query(
    `UPDATE holds SET expires_at = clock_timestamp() + $2 * interval '1 millisecond'
     WHERE id = $1`,
    [holdId, delayMs],
  );

  // 3. At once: the confirm through nginx, and the expiry again and again for 100 ms.
  const [confirm] = await Promise.all([
    call('POST', `/holds/${holdId}/confirm`, { userId }),
    runExpiryFor(100),
  ]);

  // 4. If the confirm lost, the expiry may still be on its way: wait until the hold is decided.
  await waitFor(async () => (await holdStatus(holdId)) !== 'active', {
    timeoutMs: 3000,
    message: `hold ${holdId} (run ${run}) is still active`,
  });

  const bookings = await db.query<{ id: string; seat_ids: string[] }>(
    `SELECT id, seat_ids FROM bookings WHERE hold_id = $1`,
    [holdId],
  );
  const seat = await db.query<{
    hold_id: string | null;
    booking_id: string | null;
  }>(
    `SELECT hold_id, booking_id FROM seats WHERE event_id = $1 AND seat_id = $2`,
    [eventId, seatId],
  );
  // Release jobs for this hold: written in the same transaction as an expiry.
  const releases = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM seat_releases WHERE hold_id = $1`,
    [holdId],
  );
  const observed = {
    run,
    delayMs,
    confirmStatus: confirm.status,
    errorCode: confirm.body?.error?.code ?? null,
    holdStatus: await holdStatus(holdId),
    bookings: bookings.rows,
    seat: seat.rows[0],
    releases: releases.rows[0].count,
  };

  // Exactly one of the two results below. Anything else (both, neither, a 500) fails.
  if (confirm.status === 200) {
    // The user has the booking, and the seat belongs to it.
    const bookingId = confirm.body.bookingId;
    expect(observed).toEqual({
      run,
      delayMs,
      confirmStatus: 200,
      errorCode: null,
      holdStatus: 'confirmed',
      bookings: [{ id: bookingId, seat_ids: [seatId] }],
      seat: { hold_id: null, booking_id: bookingId },
      releases: 0,
    });
    return 'confirm won';
  }

  // The seat is released (exactly once) and there is no booking.
  expect(observed).toEqual({
    run,
    delayMs,
    confirmStatus: 409,
    errorCode: 'HOLD_EXPIRED',
    holdStatus: 'expired',
    bookings: [],
    seat: { hold_id: null, booking_id: null },
    releases: 1,
  });
  return 'expiry won';
}

// A different seat each run: A-1-1, A-2-1, … E-10-1.
function seatForRun(run: number): string {
  const section = 'ABCDE'[Math.floor(run / 10)];
  const row = (run % 10) + 1;
  return `${section}-${row}-1`;
}

// Runs the worker's expiry code back to back for `ms`, like a worker with no sleep.
async function runExpiryFor(ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await expireOneHold(db, holdsRepository);
  }
}

async function holdStatus(holdId: string): Promise<string> {
  const result = await db.query<{ status: string }>(
    `SELECT status FROM holds WHERE id = $1`,
    [holdId],
  );
  return result.rows[0].status;
}
