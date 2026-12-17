import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/queryable';

export type ActiveHoldRow = {
  id: string;
  event_id: string;
  seat_ids: string[];
  expires_at: Date;
  from_waitlist_entry_id: string | null; // set when the hold is a waitlist offer
};

export type BookingRow = {
  id: string;
  event_id: string;
  seat_ids: string[];
  created_at: Date;
};

export type WaitlistEntryRow = {
  id: string;
  event_id: string;
  section: string;
  seat_count: number;
  status: 'waiting' | 'offered';
  position: number | null; // null unless waiting
};

// SQL for GET /me: what the user has right now, across all events.
// One method per statement; the service passes the pool (no transaction).
@Injectable()
export class MeRepository {
  // The user's most recent hold that is active and not past its expiry (database clock).
  // A hold past expires_at is no longer shown, even before a worker marks it expired.
  async findActiveHold(
    db: Queryable,
    userId: string,
  ): Promise<ActiveHoldRow | null> {
    const result = await db.query<ActiveHoldRow>(
      `SELECT id, event_id, seat_ids, expires_at, from_waitlist_entry_id
       FROM holds
       WHERE user_id = $1 AND status = 'active' AND expires_at > clock_timestamp()
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId],
    );
    return result.rows[0] ?? null;
  }

  // The user's bookings, oldest first.
  async listBookings(db: Queryable, userId: string): Promise<BookingRow[]> {
    const result = await db.query<BookingRow>(
      `SELECT id, event_id, seat_ids, created_at
       FROM bookings
       WHERE user_id = $1
       ORDER BY created_at, id`,
      [userId],
    );
    return result.rows;
  }

  // The user's waitlist entries that are waiting or offered (not cancelled), in join order.
  // position: how many waiting entries in the same event and section joined at or before
  // this one (1 = next in line). Only waiting entries have a position.
  async listWaitlistEntries(
    db: Queryable,
    userId: string,
  ): Promise<WaitlistEntryRow[]> {
    const result = await db.query<WaitlistEntryRow>(
      `SELECT w.id, w.event_id, w.section, w.seat_count, w.status,
         CASE WHEN w.status = 'waiting' THEN
           (SELECT count(*)::int FROM waitlist_entries o
            WHERE o.event_id = w.event_id AND o.section = w.section
              AND o.status = 'waiting' AND o.seq <= w.seq)
         END AS position
       FROM waitlist_entries w
       WHERE w.user_id = $1 AND w.status <> 'cancelled'
       ORDER BY w.seq`,
      [userId],
    );
    return result.rows;
  }

  // The database clock right now. The web page uses it to correct its countdown
  // when the computer's clock is wrong.
  async serverTime(db: Queryable): Promise<Date> {
    const result = await db.query<{ now: Date }>(
      `SELECT clock_timestamp() AS now`,
    );
    return result.rows[0].now;
  }
}
