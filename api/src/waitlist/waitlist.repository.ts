import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/queryable';

// A release job as the waitlist worker claims it.
export type PendingReleaseRow = {
  id: string; // bigint: pg returns it as a string
  event_id: string;
  section: string;
};

// A seat the worker may offer: free, or parked by the release job it is working on.
export type CandidateSeatRow = {
  seat_id: string;
  row_no: number;
  seat_no: number;
};

// A waiting entry, in join order.
export type WaitingEntryRow = {
  id: string;
  user_id: string;
  seat_count: number;
};

// SQL for waitlist entries (join, leave) and for working through a release job
// (the waitlist worker). One method per statement; `db` is the pool or a transaction's
// client, given by the caller. No business decisions and no errors here.
@Injectable()
export class WaitlistRepository {
  // --- Join and leave (WaitlistService) ---

  // Throws a 23505 on waitlist_one_waiting_per_user_section if this user already has
  // a waiting entry for this section. seq is the strict join order.
  async insertEntry(
    db: Queryable,
    entry: { eventId: string; userId: string; section: string; count: number },
  ): Promise<{ id: string; seq: string }> {
    const result = await db.query<{ id: string; seq: string }>(
      `INSERT INTO waitlist_entries (event_id, user_id, section, seat_count)
       VALUES ($1, $2, $3, $4)
       RETURNING id, seq`,
      [entry.eventId, entry.userId, entry.section, entry.count],
    );
    return result.rows[0];
  }

  // How many waiting entries in this section joined at or before `seq` (1 = next in line).
  async positionOf(
    db: Queryable,
    eventId: string,
    section: string,
    seq: string,
  ): Promise<number> {
    const result = await db.query<{ position: number }>(
      `SELECT count(*)::int AS position FROM waitlist_entries
       WHERE event_id = $1 AND section = $2 AND status = 'waiting' AND seq <= $3`,
      [eventId, section, seq],
    );
    return result.rows[0].position;
  }

  // Cancels the entry only if it is this user's and still waiting.
  // Returns false when nothing matched.
  async cancelWaitingEntry(
    db: Queryable,
    entryId: string,
    userId: string,
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE waitlist_entries SET status = 'cancelled', updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'waiting'`,
      [entryId, userId],
    );
    return (result.rowCount ?? 0) === 1;
  }

  // Why a leave matched nothing. Null when the entry doesn't exist or belongs to someone else.
  async findEntry(
    db: Queryable,
    entryId: string,
    userId: string,
  ): Promise<{ status: string } | null> {
    const result = await db.query<{ status: string }>(
      `SELECT status FROM waitlist_entries WHERE id = $1 AND user_id = $2`,
      [entryId, userId],
    );
    return result.rows[0] ?? null;
  }

  // --- Working through a release job (worker/process-one-release.ts) ---

  // Claims the next release job that hasn't been processed and locks its row.
  // SKIP LOCKED: a job locked by the other worker is passed by, not waited for.
  // ORDER BY attempts: a job that keeps failing moves behind fresh ones.
  // Returns null when there is nothing to do.
  async claimPendingRelease(db: Queryable): Promise<PendingReleaseRow | null> {
    const result = await db.query<PendingReleaseRow>(
      `SELECT id, event_id, section FROM seat_releases
       WHERE processed_at IS NULL
       ORDER BY attempts, id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    );
    return result.rows[0] ?? null;
  }

  // One allocation per (event, section) at a time: a second job for the same section
  // waits here until the first one commits. Released at COMMIT or ROLLBACK.
  async lockSection(
    db: Queryable,
    eventId: string,
    section: string,
  ): Promise<void> {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1 || '/' || $2))`, [
      eventId,
      section,
    ]);
  }

  // The seats this job may offer: every free seat in the section, plus the seats this
  // job parked. Locked in seat_id order, the same order as every other seat lock.
  async lockCandidateSeats(
    db: Queryable,
    eventId: string,
    section: string,
    releaseId: string,
  ): Promise<CandidateSeatRow[]> {
    const result = await db.query<CandidateSeatRow>(
      `SELECT seat_id, row_no, seat_no FROM seats
       WHERE event_id = $1 AND section = $2
         AND hold_id IS NULL AND booking_id IS NULL
         AND (release_id IS NULL OR release_id = $3)
       ORDER BY seat_id FOR UPDATE`,
      [eventId, section, releaseId],
    );
    return result.rows;
  }

  // The section's waiting entries in join order, locked, skipping users who already
  // have an active hold for the event (R2: one active hold per user). Those keep waiting.
  async lockWaitingEntries(
    db: Queryable,
    eventId: string,
    section: string,
  ): Promise<WaitingEntryRow[]> {
    const result = await db.query<WaitingEntryRow>(
      `SELECT w.id, w.user_id, w.seat_count FROM waitlist_entries w
       WHERE w.event_id = $1 AND w.section = $2 AND w.status = 'waiting'
         AND NOT EXISTS (SELECT 1 FROM holds h
                         WHERE h.event_id = w.event_id AND h.user_id = w.user_id
                           AND h.status = 'active')
       ORDER BY w.seq
       FOR UPDATE OF w`,
      [eventId, section],
    );
    return result.rows;
  }

  // Gives the seats to the offer hold. One UPDATE sets hold_id and clears release_id,
  // so a seat never has two owners. Returns how many rows changed.
  async assignSeatsToOffer(
    db: Queryable,
    eventId: string,
    seatIds: string[],
    offerId: string,
  ): Promise<number> {
    const result = await db.query(
      `UPDATE seats SET hold_id = $3, release_id = NULL
       WHERE event_id = $1 AND seat_id = ANY($2::text[])`,
      [eventId, seatIds, offerId],
    );
    return result.rowCount ?? 0;
  }

  // waiting → offered, only if still waiting. Returns false when nothing matched.
  async markEntryOffered(db: Queryable, entryId: string): Promise<boolean> {
    const result = await db.query(
      `UPDATE waitlist_entries SET status = 'offered', updated_at = now()
       WHERE id = $1 AND status = 'waiting'`,
      [entryId],
    );
    return (result.rowCount ?? 0) === 1;
  }

  // The parked seats nobody got go back on sale.
  async unparkLeftoverSeats(db: Queryable, releaseId: string): Promise<void> {
    await db.query(`UPDATE seats SET release_id = NULL WHERE release_id = $1`, [
      releaseId,
    ]);
  }

  async markReleaseProcessed(
    db: Queryable,
    releaseId: string,
    offersMade: number,
  ): Promise<void> {
    await db.query(
      `UPDATE seat_releases SET processed_at = now(), offers_made = $2
       WHERE id = $1`,
      [releaseId, offersMade],
    );
  }

  // Called with the pool after a ROLLBACK, so it is saved even though the job's
  // transaction was undone. The job stays pending and moves behind fresh ones.
  async recordReleaseFailure(
    db: Queryable,
    releaseId: string,
    message: string,
  ): Promise<void> {
    await db.query(
      `UPDATE seat_releases SET attempts = attempts + 1, last_error = $2
       WHERE id = $1`,
      [releaseId, message],
    );
  }
}
