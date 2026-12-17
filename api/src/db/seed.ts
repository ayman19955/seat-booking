import { Client } from 'pg';
import { config } from '../config';
import { insertEventWithSeats } from './venue';

// `npm run seed`: creates the "Summer Concert" event once. Running it again changes nothing.
async function seed() {
  const client = new Client({ connectionString: config.databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const created = await insertEventWithSeats(client, {
      id: 'summer-concert-2027',
      name: 'Summer Concert',
      startsAtLocal: '2027-06-20 20:00',
      timezone: 'Asia/Amman',
    });
    await client.query('COMMIT');

    if (created) {
      console.log('Seed: created event summer-concert-2027 with 500 seats');
    } else {
      console.log('Seed: event summer-concert-2027 already exists, skipping');
    }
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

seed().catch((error) => {
  console.error('Seed failed:', error);
  process.exit(1);
});
