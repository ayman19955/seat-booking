import { Injectable } from '@nestjs/common';
import type { Queryable } from '../database/queryable';

export type EventRow = {
  id: string;
  name: string;
  starts_at: Date; // pg turns timestamptz into a JS Date (UTC inside)
  timezone: string;
};

// A seat's status as users see it (TASK section 2).
export type SeatStatus = 'free' | 'held' | 'booked' | 'mine';

export type SeatRow = {
  seat_id: string;
  section: string;
  row_no: number;
  seat_no: number;
  status: SeatStatus;
};

// SQL for events and their seats. One method per statement; `db` is the pool or a
// transaction's client, given by the caller. No business decisions and no errors here.
@Injectable()
export class EventsRepository {
  async eventExists(db: Queryable, eventId: string): Promise<boolean> {
    const result = await db.query(`SELECT 1 FROM events WHERE id = $1`, [
      eventId,
    ]);
    return result.rows.length > 0;
  }

  async findEvent(db: Queryable, eventId: string): Promise<EventRow | null> {
    const result = await db.query<EventRow>(
      `SELECT id, name, starts_at, timezone FROM events WHERE id = $1`,
      [eventId],
    );
    return result.rows[0] ?? null;
  }

  // The event's sections in alphabetical order, e.g. ['A', 'B', 'C', 'D', 'E'].
  async listSections(db: Queryable, eventId: string): Promise<string[]> {
    const result = await db.query<{ sections: string[] | null }>(
      `SELECT array_agg(DISTINCT section ORDER BY section) AS sections
       FROM seats WHERE event_id = $1`,
      [eventId],
    );
    // array_agg over no rows gives NULL, not an empty array.
    return result.rows[0].sections ?? [];
  }

  // Every seat of the event with its status, ordered by section, row and seat number.
  // Every seat is 'free' for now: the hold and booking columns come with the next migration.
  async listSeatsWithStatus(
    db: Queryable,
    eventId: string,
  ): Promise<SeatRow[]> {
    const result = await db.query<SeatRow>(
      `SELECT seat_id, section, row_no, seat_no, 'free' AS status
       FROM seats
       WHERE event_id = $1
       ORDER BY section, row_no, seat_no`,
      [eventId],
    );
    return result.rows;
  }
}
