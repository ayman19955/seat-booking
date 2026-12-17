// The success bodies of POST /events/:eventId/holds and POST /holds/:holdId/confirm,
// like a Laravel API Resource. Kept in one place because, from Part 8, the stored
// idempotency response must be exactly the same body as a live one.

// 201 → { holdId, seatIds, status: 'active', expiresAt }
export function holdCreatedBody(hold: {
  id: string;
  seatIds: string[];
  expiresAt: Date;
}) {
  return {
    holdId: hold.id,
    seatIds: hold.seatIds, // in the order the client sent them
    status: 'active',
    expiresAt: hold.expiresAt.toISOString(), // UTC, set by the database clock
  };
}

// 200 → { bookingId, seatIds }
export function holdConfirmedBody(booking: { id: string; seatIds: string[] }) {
  return {
    bookingId: booking.id,
    seatIds: booking.seatIds,
  };
}
