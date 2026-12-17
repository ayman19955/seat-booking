import { db } from './db';

// SQL checks that must always find nothing, whatever happened before.
// Each query returns the rows that break one rule; a correct system returns none.
// Used at the end of the concurrency tests: expect(await findInvariantViolations(eventId)).toEqual([])
const checks: { rule: string; sql: string }[] = [
  {
    rule: 'a seat is listed in two bookings (double booking)',
    sql: `SELECT seat_id, count(*)::int AS bookings
          FROM bookings b, unnest(b.seat_ids) AS seat_id
          WHERE b.event_id = $1
          GROUP BY seat_id HAVING count(*) > 1`,
  },
  {
    rule: 'a seat points at a hold that is not active',
    sql: `SELECT s.seat_id, h.id AS hold_id, h.status
          FROM seats s JOIN holds h ON h.id = s.hold_id
          WHERE s.event_id = $1 AND h.status <> 'active'`,
  },
  {
    rule: 'a seat points at a booking that does not list it',
    sql: `SELECT s.seat_id, b.id AS booking_id
          FROM seats s JOIN bookings b ON b.id = s.booking_id
          WHERE s.event_id = $1 AND NOT (s.seat_id = ANY(b.seat_ids))`,
  },
  {
    rule: 'a seat is listed in two active holds',
    sql: `SELECT seat_id, count(*)::int AS holds
          FROM holds h, unnest(h.seat_ids) AS seat_id
          WHERE h.event_id = $1 AND h.status = 'active'
          GROUP BY seat_id HAVING count(*) > 1`,
  },
  {
    rule: 'an active hold whose seats do not all point back at it',
    sql: `SELECT h.id AS hold_id, held.seat_id, s.hold_id AS seat_points_at
          FROM holds h
          CROSS JOIN unnest(h.seat_ids) AS held(seat_id)
          LEFT JOIN seats s ON s.event_id = h.event_id AND s.seat_id = held.seat_id
          WHERE h.event_id = $1 AND h.status = 'active'
            AND s.hold_id IS DISTINCT FROM h.id`,
  },
  {
    rule: 'a waitlist entry got more than one offer',
    sql: `SELECT from_waitlist_entry_id AS entry_id, count(*)::int AS offers
          FROM holds
          WHERE event_id = $1 AND from_waitlist_entry_id IS NOT NULL
          GROUP BY from_waitlist_entry_id HAVING count(*) > 1`,
  },
];

// Runs every check for one event. Returns one readable line per broken row, or [] when all is well.
export async function findInvariantViolations(
  eventId: string,
): Promise<string[]> {
  const violations: string[] = [];
  for (const check of checks) {
    const result = await db.query(check.sql, [eventId]);
    for (const row of result.rows) {
      violations.push(`${check.rule}: ${JSON.stringify(row)}`);
    }
  }
  return violations;
}
