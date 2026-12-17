import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/queryable';

// A seat as the hold flow sees it: the owner columns tell whether it is free.
export type LockedSeatRow = {
  seat_id: string;
  hold_id: string | null;
  booking_id: string | null;
};

export type HoldStatus = 'active' | 'confirmed' | 'expired' | 'cancelled';

export type HoldStateRow = {
  status: HoldStatus;
  past_expiry: boolean; // expires_at <= the database clock right now
};

// SQL for holds, bookings and a hold's seats. One method per statement; `db` is the
// transaction's client (or the pool), given by the caller. No business decisions and
// no errors here: database errors pass through to the service.
@Injectable()
export class HoldsRepository {
  // Locks the requested seats in one fixed order (seat_id) and reads who owns them.
  // Every transaction that locks seats uses this order, so two of them can't wait
  // for each other in a circle (no deadlocks). Unknown ids simply return no row.
  async lockSeats(
    db: Queryable,
    eventId: string,
    seatIds: string[],
  ): Promise<LockedSeatRow[]> {
    const result = await db.query<LockedSeatRow>(
      `SELECT seat_id, hold_id, booking_id
       FROM seats WHERE event_id = $1 AND seat_id = ANY($2::text[])
       ORDER BY seat_id FOR UPDATE`,
      [eventId, seatIds],
    );
    return result.rows;
  }

  // created_at and expires_at come from the column defaults: the same now(),
  // so they are exactly 10 minutes apart (R4). The API never sends a time.
  // Throws a 23505 on holds_one_active_per_user if the user already has an active hold.
  async insertHold(
    db: Queryable,
    hold: { eventId: string; userId: string; seatIds: string[] },
  ): Promise<{ id: string; expires_at: Date }> {
    const result = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO holds (event_id, user_id, seat_ids) VALUES ($1, $2, $3)
       RETURNING id, expires_at`,
      [hold.eventId, hold.userId, hold.seatIds],
    );
    return result.rows[0];
  }

  // Gives the seats to the hold, but only seats that are still free.
  // Returns how many rows changed; the service checks it equals the number of seats.
  async assignSeatsToHold(
    db: Queryable,
    eventId: string,
    seatIds: string[],
    holdId: string,
  ): Promise<number> {
    const result = await db.query(
      `UPDATE seats SET hold_id = $3
       WHERE event_id = $1 AND seat_id = ANY($2::text[])
         AND hold_id IS NULL AND booking_id IS NULL`,
      [eventId, seatIds, holdId],
    );
    return result.rowCount ?? 0;
  }

  // Confirms the hold only if it is this user's, still active and not past its expiry
  // (database clock at this moment). Returns null when nothing matched.
  async confirmActiveHold(
    db: Queryable,
    holdId: string,
    userId: string,
  ): Promise<{ event_id: string; seat_ids: string[] } | null> {
    const result = await db.query<{ event_id: string; seat_ids: string[] }>(
      `UPDATE holds SET status = 'confirmed', ended_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'active'
         AND expires_at > clock_timestamp()
       RETURNING event_id, seat_ids`,
      [holdId, userId],
    );
    return result.rows[0] ?? null;
  }

  // Cancels the hold only if it is this user's, still active and not past its expiry.
  // Returns false when nothing matched.
  async cancelActiveHold(
    db: Queryable,
    holdId: string,
    userId: string,
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE holds SET status = 'cancelled', ended_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'active'
         AND expires_at > clock_timestamp()
       RETURNING id`,
      [holdId, userId],
    );
    return result.rows.length > 0;
  }

  // Why a confirm or cancel matched nothing. Null when the hold doesn't exist
  // or belongs to someone else.
  async findHoldState(
    db: Queryable,
    holdId: string,
    userId: string,
  ): Promise<HoldStateRow | null> {
    const result = await db.query<HoldStateRow>(
      `SELECT status, expires_at <= clock_timestamp() AS past_expiry
       FROM holds WHERE id = $1 AND user_id = $2`,
      [holdId, userId],
    );
    return result.rows[0] ?? null;
  }

  async insertBooking(
    db: Queryable,
    booking: {
      eventId: string;
      userId: string;
      holdId: string;
      seatIds: string[];
    },
  ): Promise<{ id: string }> {
    const result = await db.query<{ id: string }>(
      `INSERT INTO bookings (event_id, user_id, hold_id, seat_ids)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [booking.eventId, booking.userId, booking.holdId, booking.seatIds],
    );
    return result.rows[0];
  }

  // Locks the hold's seats in the same fixed order as lockSeats.
  async lockSeatsOfHold(
    db: Queryable,
    holdId: string,
  ): Promise<{ seat_id: string }[]> {
    const result = await db.query<{ seat_id: string }>(
      `SELECT seat_id FROM seats WHERE hold_id = $1 ORDER BY seat_id FOR UPDATE`,
      [holdId],
    );
    return result.rows;
  }

  // One UPDATE sets booking_id and clears hold_id, so a seat never has two owners,
  // not even for a moment. Returns how many rows changed.
  async moveSeatsToBooking(
    db: Queryable,
    holdId: string,
    bookingId: string,
  ): Promise<number> {
    const result = await db.query(
      `UPDATE seats SET booking_id = $2, hold_id = NULL WHERE hold_id = $1`,
      [holdId, bookingId],
    );
    return result.rowCount ?? 0;
  }

  // The seats go back on sale.
  async freeSeatsOfHold(db: Queryable, holdId: string): Promise<void> {
    await db.query(`UPDATE seats SET hold_id = NULL WHERE hold_id = $1`, [
      holdId,
    ]);
  }

  // Expiry worker: finds one active hold that has reached its expiry time (database
  // clock at this moment) and locks its row. SKIP LOCKED: a hold whose row is locked
  // right now (a confirm in progress, or the other worker expiring it) is skipped,
  // not waited for. Returns null when no hold is due.
  async lockOneDueHold(db: Queryable): Promise<{ id: string } | null> {
    const result = await db.query<{ id: string }>(
      `SELECT id FROM holds
       WHERE status = 'active' AND expires_at <= clock_timestamp()
       ORDER BY expires_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    );
    return result.rows[0] ?? null;
  }

  // Marks the hold expired, but only if it is still active (a second guard: the row
  // is already locked by lockOneDueHold). Returns false when nothing matched.
  async markHoldExpired(db: Queryable, holdId: string): Promise<boolean> {
    const result = await db.query(
      `UPDATE holds SET status = 'expired', ended_at = now()
       WHERE id = $1 AND status = 'active'`,
      [holdId],
    );
    return (result.rowCount ?? 0) === 1;
  }
}
