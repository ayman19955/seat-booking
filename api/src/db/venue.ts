import { ClientBase } from 'pg';

// Creates one event with the venue's 500 seats: sections A–E, rows 1–10, seats 1–10.
// Used by the seed, and later by the tests and the load script to create their own events.
//
// startsAtLocal is the wall-clock time in the event's time zone, e.g. '2027-06-20 20:00'.
// PostgreSQL converts it to UTC with its own time zone data.
//
// Returns false, and inserts nothing, if an event with this id already exists.
// The caller owns the transaction (BEGIN / COMMIT).
export async function insertEventWithSeats(
  client: ClientBase,
  event: { id: string; name: string; startsAtLocal: string; timezone: string },
): Promise<boolean> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO events (id, name, starts_at, timezone)
     VALUES ($1, $2, ($3::timestamp AT TIME ZONE $4), $4)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
    [event.id, event.name, event.startsAtLocal, event.timezone],
  );
  if (inserted.rowCount === 0) {
    return false;
  }

  // 5 sections × 10 rows × 10 seats = 500 rows, built in one statement.
  await client.query(
    `INSERT INTO seats (event_id, seat_id, section, row_no, seat_no)
     SELECT $1, section || '-' || row_no || '-' || seat_no, section, row_no, seat_no
     FROM unnest(ARRAY['A', 'B', 'C', 'D', 'E']) AS section,
          generate_series(1, 10) AS row_no,
          generate_series(1, 10) AS seat_no`,
    [event.id],
  );
  return true;
}
