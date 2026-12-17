import { db } from './support/db';
import { call } from './support/http';
import { createTestEvent } from './support/test-event';

// The seeded demo event. These tests only read it.
const DEMO_EVENT = 'summer-concert-2027';

// A fresh event with 500 free seats, for the checks that need every seat free.
let testEventId: string;

beforeAll(async () => {
  testEventId = await createTestEvent();
});

afterAll(async () => {
  await db.end();
});

const readEndpoints = [`/events/${DEMO_EVENT}`, `/events/${DEMO_EVENT}/seats`];

const invalidRequestBody = {
  error: { code: 'INVALID_REQUEST', message: expect.any(String) },
};

describe('X-User-Id', () => {
  it.each(readEndpoints)('%s without X-User-Id → 400', async (path) => {
    const response = await call('GET', path);

    expect(response.status).toBe(400);
    expect(response.body).toEqual(invalidRequestBody);
  });

  it.each(readEndpoints)('%s with an empty X-User-Id → 400', async (path) => {
    const response = await call('GET', path, { userId: '' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual(invalidRequestBody);
  });

  it.each(readEndpoints)('%s with 51 characters → 400', async (path) => {
    const response = await call('GET', path, { userId: 'u'.repeat(51) });

    expect(response.status).toBe(400);
    expect(response.body).toEqual(invalidRequestBody);
  });

  it.each(readEndpoints)('%s with 50 characters → 200', async (path) => {
    const response = await call('GET', path, { userId: 'u'.repeat(50) });

    expect(response.status).toBe(200);
  });
});

describe('GET /events/:eventId', () => {
  it('returns the seeded event', async () => {
    const response = await call('GET', `/events/${DEMO_EVENT}`, {
      userId: 'alice',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: 'summer-concert-2027',
      name: 'Summer Concert',
      startsAt: '2027-06-20T17:00:00.000Z', // 20:00 in Amman (UTC+3)
      timezone: 'Asia/Amman',
      sections: ['A', 'B', 'C', 'D', 'E'],
    });
  });

  it('unknown event → 404 EVENT_NOT_FOUND', async () => {
    const response = await call('GET', '/events/no-such-event', {
      userId: 'alice',
    });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'EVENT_NOT_FOUND', message: expect.any(String) },
    });
  });
});

describe('GET /events/:eventId/seats', () => {
  it('returns 500 seats, all free', async () => {
    const response = await call('GET', `/events/${testEventId}/seats`, {
      userId: 'alice',
    });

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(500);
    const statuses = new Set(
      response.body.map((seat: { status: string }) => seat.status),
    );
    expect(statuses).toEqual(new Set(['free']));
  });

  it('describes B-4-7 as section B, row 4, number 7', async () => {
    const response = await call('GET', `/events/${testEventId}/seats`, {
      userId: 'alice',
    });

    const seat = response.body.find(
      (s: { seatId: string }) => s.seatId === 'B-4-7',
    );
    expect(seat).toEqual({
      seatId: 'B-4-7',
      section: 'B',
      row: 4,
      number: 7,
      status: 'free',
    });
  });

  it('unknown event → 404 EVENT_NOT_FOUND', async () => {
    const response = await call('GET', '/events/no-such-event/seats', {
      userId: 'alice',
    });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'EVENT_NOT_FOUND', message: expect.any(String) },
    });
  });
});

describe('unknown route', () => {
  it('→ 404 NOT_FOUND in the error format', async () => {
    const response = await call('GET', '/no-such-route', { userId: 'alice' });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'NOT_FOUND', message: expect.any(String) },
    });
  });
});

describe('CORS', () => {
  it('allows the preflight from the web page', async () => {
    const response = await call('OPTIONS', `/events/${DEMO_EVENT}`, {
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'x-user-id',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-headers')).toContain(
      'X-User-Id',
    );
    expect(response.headers.get('access-control-expose-headers')).toContain(
      'Retry-After',
    );
  });

  // Browsers read Access-Control-Expose-Headers from the real response, not the preflight.
  it('lets the page read Retry-After on a normal response', async () => {
    const response = await call('GET', `/events/${DEMO_EVENT}`, {
      userId: 'alice',
      headers: { Origin: 'http://localhost:3000' },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-expose-headers')).toContain(
      'Retry-After',
    );
  });
});
