import type { PoolClient } from 'pg';
import { HoldsRepository } from './holds.repository';

// THE one place where a hold's seats are released. Cancel (HoldsService.cancelHold) and
// expiry (worker/expire-one-hold.ts) call it right after changing the hold's status,
// so both happen in one transaction.
//
// It runs inside the caller's transaction, with the caller's client: it never runs
// BEGIN or COMMIT itself.
//
// The seats don't go straight back on sale. They are parked (seats.release_id) and one
// release job (a seat_releases row) is created per section, in this same transaction.
// The waitlist worker then offers them to waiting users, or frees them (R7). Parked
// seats show as 'held', so nobody can take them before the waitlist had its turn.
export async function releaseHoldSeats(
  client: PoolClient,
  holdsRepository: HoldsRepository,
  holdId: string,
  reason: 'expired' | 'cancelled',
): Promise<void> {
  // Lock order: the caller already holds the hold row's lock; now the seats, in seat_id order.
  const seats = await holdsRepository.lockSeatsOfHold(client, holdId);

  // A hold may span sections; the waitlist is per section, so one job per section.
  // The seats come in seat_id order, so the sections come out in alphabetical order.
  const sections = [...new Set(seats.map((seat) => seat.section))];
  for (const section of sections) {
    const release = await holdsRepository.insertSeatRelease(client, {
      eventId: seats[0].event_id, // every seat of a hold is in the hold's event
      section,
      holdId,
      reason,
    });
    await holdsRepository.parkSeatsOfHold(client, holdId, section, release.id);
  }
}
