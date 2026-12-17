import type { PoolClient } from 'pg';
import { HoldsRepository } from './holds.repository';

// THE one place where a hold's seats are released. Cancel (HoldsService.cancelHold) and
// expiry (worker/expire-one-hold.ts) call it right after changing the hold's status,
// so both happen in one transaction.
//
// It runs inside the caller's transaction, with the caller's client: it never runs
// BEGIN or COMMIT itself.
//
// `reason` is not stored yet: from Part 6 it is written to seat_releases,
// when released seats are kept back for the waitlist.
export async function releaseHoldSeats(
  client: PoolClient,
  holdsRepository: HoldsRepository,
  holdId: string,
  reason: 'expired' | 'cancelled',
): Promise<void> {
  // Lock order: the caller already holds the hold row's lock; now the seats, in seat_id order.
  await holdsRepository.lockSeatsOfHold(client, holdId);
  await holdsRepository.freeSeatsOfHold(client, holdId);
}
