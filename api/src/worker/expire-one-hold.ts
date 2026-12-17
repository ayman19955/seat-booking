import type { Pool } from 'pg';
import { HoldsRepository } from '../holds/holds.repository';
import { releaseHoldSeats } from '../holds/release-hold-seats';

// One expiry = one transaction. Like a Laravel job's handle(): it owns its transaction
// and runs every statement through the repository. A plain function, so the expiry
// loop calls it and T2 calls the exact same code.
//
// Returns true when it expired a hold, false when no hold was due.
//
// R5 (confirm vs expiry): both need the hold row's lock. If this function locks the row
// first, a confirm waits, then finds the status 'expired' and answers HOLD_EXPIRED.
// If the confirm locks it first, lockOneDueHold skips the row, and once the confirm
// commits the status is 'confirmed', so no later round picks it up.
//
// Two workers: lockOneDueHold uses SKIP LOCKED, so while one worker has a hold locked,
// the other passes it by and takes the next due hold, or none.
export async function expireOneHold(
  pool: Pool,
  holdsRepository: HoldsRepository,
): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const hold = await holdsRepository.lockOneDueHold(client);
    if (hold === null) {
      await client.query('COMMIT');
      return false;
    }

    // The row is locked and was active a moment ago, so this must match.
    // Anything else is a bug, and we roll back.
    const expired = await holdsRepository.markHoldExpired(client, hold.id);
    if (!expired) {
      throw new Error(`Hold ${hold.id}: locked as due, but no longer active`);
    }

    // Lock order: the hold row is locked; releaseHoldSeats locks its seats next.
    await releaseHoldSeats(client, holdsRepository, hold.id, 'expired');

    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release(); // always give the connection back to the pool
  }
}
