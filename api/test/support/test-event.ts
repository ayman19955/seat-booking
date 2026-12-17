import { randomUUID } from 'node:crypto';
import { insertEventWithSeats } from '../../src/db/venue';
import { db } from './db';

// Creates a fresh event with the venue's 500 free seats and returns its id ('test-<uuid>').
// Each test file makes its own event, so tests never change the demo event
// (summer-concert-2027) and can run again and again.
export async function createTestEvent(): Promise<string> {
  const eventId = `test-${randomUUID()}`;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await insertEventWithSeats(client, {
      id: eventId,
      name: 'Test Event',
      startsAtLocal: '2027-06-20 20:00',
      timezone: 'Asia/Amman',
    });
    await client.query('COMMIT');
    return eventId;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
