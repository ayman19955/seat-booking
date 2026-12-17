import type { Pool } from 'pg';
import { HoldsRepository } from '../holds/holds.repository';
import { WaitlistRepository } from '../waitlist/waitlist.repository';
import { pickOfferSeats } from './pick-offer-seats';

// One release job = one transaction (R7). Like a Laravel job's handle(): it owns its
// transaction and runs every statement through the repositories. A plain function,
// like expireOneHold, so the loop and tests can call the same code.
//
// A release job (a seat_releases row) was written in the same transaction that parked
// a hold's seats in one section (cancel or expiry, see holds/release-hold-seats.ts).
// This function gives those seats, and any other free seats in the section, to the
// section's waiting entries in join order. Every entry that still fits gets one offer.
// The parked seats nobody got go back on sale.
//
// Returns true when it processed a job, false when there was none.
//
// Exactly once (R10): the job row is claimed with SKIP LOCKED, so two workers never take
// the same job. Everything (offers, entries, leftovers, processed_at) commits together,
// or nothing does: after a failure or a crash the job is still pending, its seats are
// still parked, and a worker takes it again.
export async function processOneRelease(
  pool: Pool,
  holdsRepository: HoldsRepository,
  waitlistRepository: WaitlistRepository,
): Promise<boolean> {
  const client = await pool.connect();
  let releaseId: string | null = null;
  try {
    await client.query('BEGIN');

    const release = await waitlistRepository.claimPendingRelease(client);
    if (release === null) {
      await client.query('COMMIT');
      return false;
    }
    releaseId = release.id;
    const eventId = release.event_id;

    // One allocation per section at a time, so two jobs for the same section can't
    // offer to the same entries or pick from the same free seats in parallel.
    await waitlistRepository.lockSection(client, eventId, release.section);

    // Lock order: seats (in seat_id order), then waitlist entries, then the offer holds.
    // The API's hold request also locks seats before it inserts a hold, so the two can't
    // wait for each other in a circle.
    let candidates = await waitlistRepository.lockCandidateSeats(
      client,
      eventId,
      release.section,
      release.id,
    );
    const entries = await waitlistRepository.lockWaitingEntries(
      client,
      eventId,
      release.section,
    );

    let offersMade = 0;
    for (const entry of entries) {
      // Doesn't fit in the seats that are left: this entry keeps waiting (and its place).
      if (entry.seat_count > candidates.length) {
        continue;
      }

      const seatIds = pickOfferSeats(candidates, entry.seat_count);

      // The offer is a normal 10-minute hold, marked with the entry it came from.
      // holds_one_offer_per_entry: a second offer for the same entry is impossible.
      const offer = await holdsRepository.insertHold(client, {
        eventId,
        userId: entry.user_id,
        seatIds,
        fromWaitlistEntryId: entry.id,
      });

      // The seats are locked and were free or parked by this job, so every row must
      // match. Anything else is a bug, and we roll back.
      const assigned = await waitlistRepository.assignSeatsToOffer(
        client,
        eventId,
        seatIds,
        offer.id,
      );
      if (assigned !== entry.seat_count) {
        throw new Error(
          `Release ${release.id}: offer ${offer.id} got ${assigned} seats, expected ${entry.seat_count}`,
        );
      }

      // The entry row is locked and was waiting, so this must match too.
      const offered = await waitlistRepository.markEntryOffered(
        client,
        entry.id,
      );
      if (!offered) {
        throw new Error(
          `Release ${release.id}: entry ${entry.id} was locked as waiting, but is no longer waiting`,
        );
      }

      // Each seat goes to one offer only.
      candidates = candidates.filter((seat) => !seatIds.includes(seat.seat_id));
      offersMade++;
    }

    // Whatever this job parked and nobody got goes back on sale.
    await waitlistRepository.unparkLeftoverSeats(client, release.id);
    await waitlistRepository.markReleaseProcessed(
      client,
      release.id,
      offersMade,
    );

    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    // Count the failure outside the rolled-back transaction (with the pool), so the job
    // moves behind fresh ones instead of blocking them. It stays pending.
    if (releaseId !== null) {
      await waitlistRepository.recordReleaseFailure(
        pool,
        releaseId,
        String(error),
      );
    }
    throw error;
  } finally {
    client.release(); // always give the connection back to the pool
  }
}
