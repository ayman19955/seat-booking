import { db } from './support/db';
import { call } from './support/http';

afterAll(async () => {
  await db.end();
});

describe('GET /health', () => {
  it('answers 200 with database and redis ok, without X-User-Id', async () => {
    const response = await call('GET', '/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      instance: expect.stringMatching(/^api-[12]$/),
      database: 'ok',
      redis: 'ok',
    });
  });

  it('is answered by both API instances', async () => {
    const instances = new Set<string | null>();
    for (let i = 0; i < 4; i++) {
      const response = await call('GET', '/health');
      instances.add(response.headers.get('x-instance'));
    }

    expect(instances).toEqual(new Set(['api-1', 'api-2']));
  });
});

describe('seed', () => {
  it('created the Summer Concert event', async () => {
    const result = await db.query<{
      name: string;
      starts_at: Date;
      timezone: string;
    }>(
      `SELECT name, starts_at, timezone FROM events WHERE id = 'summer-concert-2027'`,
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].name).toBe('Summer Concert');
    // 20:00 in Amman (UTC+3) is 17:00 UTC.
    expect(result.rows[0].starts_at.toISOString()).toBe(
      '2027-06-20T17:00:00.000Z',
    );
    expect(result.rows[0].timezone).toBe('Asia/Amman');
  });

  it('created 500 seats: 5 sections × 10 rows × 10 seats', async () => {
    const result = await db.query<{
      section: string;
      seats: number;
      rows: number;
      max_row: number;
      max_seat: number;
    }>(
      `SELECT section,
              count(*)::int               AS seats,
              count(DISTINCT row_no)::int AS rows,
              max(row_no)::int            AS max_row,
              max(seat_no)::int           AS max_seat
       FROM seats
       WHERE event_id = 'summer-concert-2027'
       GROUP BY section
       ORDER BY section`,
    );

    expect(result.rows).toEqual(
      ['A', 'B', 'C', 'D', 'E'].map((section) => ({
        section,
        seats: 100,
        rows: 10,
        max_row: 10,
        max_seat: 10,
      })),
    );
  });
});
