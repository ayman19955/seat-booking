import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/queryable';

export type ActiveHoldRow = {
  id: string;
  event_id: string;
  seat_ids: string[];
  expires_at: Date;
};

export type BookingRow = {
  id: string;
  event_id: string;
  seat_ids: string[];
  created_at: Date;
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
      `SELECT id, event_id, seat_ids, expires_at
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

  // The database clock right now. The web page uses it to correct its countdown
  // when the computer's clock is wrong.
  async serverTime(db: Queryable): Promise<Date> {
    const result = await db.query<{ now: Date }>(
      `SELECT clock_timestamp() AS now`,
    );
    return result.rows[0].now;
  }
}
