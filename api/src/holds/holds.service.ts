import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { ApiError } from '../common/api-error';
import { isUuid } from '../common/is-uuid';
import { PG_POOL } from '../database/database.module';
import {
  HOLDS_ONE_ACTIVE_PER_USER,
  isUniqueViolation,
} from '../database/pg-errors';
import { EventsRepository } from '../events/events.repository';
import { HoldsRepository } from './holds.repository';
import { releaseHoldSeats } from './release-hold-seats';

// The hold, confirm and cancel transactions, like a Laravel service with DB::transaction().
// Each method writes its transaction out: BEGIN, the repository calls in lock order, COMMIT.
// Every business error is decided here; the SQL is in the repositories.
@Injectable()
export class HoldsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly holdsRepository: HoldsRepository,
    private readonly eventsRepository: EventsRepository,
  ) {}

  // R1, R2, R3, R4. Seats are locked before the hold is inserted (see "Lock order" in the plan).
  async createHold(eventId: string, userId: string, seatIds: string[]) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const eventExists = await this.eventsRepository.eventExists(
        client,
        eventId,
      );
      if (!eventExists) {
        throw new ApiError(
          404,
          'EVENT_NOT_FOUND',
          `Event ${eventId} not found`,
        );
      }

      // Lock every requested seat (in seat_id order) and read its owner.
      // From here until COMMIT or ROLLBACK, no other transaction can change these seats.
      const seats = await this.holdsRepository.lockSeats(
        client,
        eventId,
        seatIds,
      );

      // Ids that matched no seat in this event.
      const foundIds = new Set(seats.map((seat) => seat.seat_id));
      const unknownIds = seatIds.filter((id) => !foundIds.has(id));
      if (unknownIds.length > 0) {
        throw new ApiError(
          400,
          'INVALID_REQUEST',
          `Unknown seat ids: ${unknownIds.join(', ')}`,
        );
      }

      // R3: all or nothing. If any seat has an owner, hold nothing and list exactly those seats.
      // A seat kept back for the waitlist (release_id) is not free either.
      const takenIds = new Set(
        seats
          .filter(
            (seat) =>
              seat.hold_id !== null ||
              seat.booking_id !== null ||
              seat.release_id !== null,
          )
          .map((seat) => seat.seat_id),
      );
      if (takenIds.size > 0) {
        const unavailable = seatIds.filter((id) => takenIds.has(id)); // request order
        throw new ApiError(
          409,
          'SEAT_UNAVAILABLE',
          seatsNotFreeMessage(unavailable),
          { unavailable },
        );
      }

      // R2: the unique index holds_one_active_per_user rejects a second active hold.
      let hold: { id: string; expires_at: Date };
      try {
        hold = await this.holdsRepository.insertHold(client, {
          eventId,
          userId,
          seatIds,
        });
      } catch (error) {
        if (isUniqueViolation(error, HOLDS_ONE_ACTIVE_PER_USER)) {
          throw new ApiError(
            409,
            'ACTIVE_HOLD_EXISTS',
            'You already have an active hold for this event',
          );
        }
        throw error;
      }

      // The write itself is conditional too ("only if still free"). The seats are locked,
      // so every row must match; anything else is a bug, and we roll back.
      const assigned = await this.holdsRepository.assignSeatsToHold(
        client,
        eventId,
        seatIds,
        hold.id,
      );
      if (assigned !== seatIds.length) {
        throw new Error(
          `Hold ${hold.id}: assigned ${assigned} seats, expected ${seatIds.length}`,
        );
      }

      await client.query('COMMIT');
      return { id: hold.id, seatIds, expiresAt: hold.expires_at };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release(); // always give the connection back to the pool
    }
  }

  // R5: the hold row decides. The conditional UPDATE locks it; an expiry worker
  // needs the same lock, so only one of them can change the status.
  async confirmHold(holdId: string, userId: string) {
    if (!isUuid(holdId)) {
      throw new ApiError(404, 'HOLD_NOT_FOUND', `Hold ${holdId} not found`);
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const hold = await this.holdsRepository.confirmActiveHold(
        client,
        holdId,
        userId,
      );
      if (hold === null) {
        const state = await this.holdsRepository.findHoldState(
          client,
          holdId,
          userId,
        );
        if (state === null) {
          // Also when the hold belongs to someone else: we don't say it exists.
          throw new ApiError(404, 'HOLD_NOT_FOUND', `Hold ${holdId} not found`);
        }
        if (
          state.status === 'expired' ||
          (state.status === 'active' && state.past_expiry)
        ) {
          throw new ApiError(409, 'HOLD_EXPIRED', `Hold ${holdId} has expired`);
        }
        throw new ApiError(
          409,
          'HOLD_NOT_ACTIVE',
          `Hold ${holdId} is already ${state.status}`,
        );
      }

      const booking = await this.holdsRepository.insertBooking(client, {
        eventId: hold.event_id,
        userId,
        holdId,
        seatIds: hold.seat_ids,
      });

      // Lock order: the hold row is already locked; now its seats, in seat_id order.
      await this.holdsRepository.lockSeatsOfHold(client, holdId);
      const moved = await this.holdsRepository.moveSeatsToBooking(
        client,
        holdId,
        booking.id,
      );
      if (moved !== hold.seat_ids.length) {
        throw new Error(
          `Hold ${holdId}: moved ${moved} seats to booking ${booking.id}, expected ${hold.seat_ids.length}`,
        );
      }

      await client.query('COMMIT');
      return { id: booking.id, seatIds: hold.seat_ids };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // R6: the status change and the release of the seats happen in one transaction.
  async cancelHold(holdId: string, userId: string): Promise<void> {
    if (!isUuid(holdId)) {
      throw new ApiError(404, 'HOLD_NOT_FOUND', `Hold ${holdId} not found`);
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const cancelled = await this.holdsRepository.cancelActiveHold(
        client,
        holdId,
        userId,
      );
      if (!cancelled) {
        const state = await this.holdsRepository.findHoldState(
          client,
          holdId,
          userId,
        );
        if (state === null) {
          throw new ApiError(404, 'HOLD_NOT_FOUND', `Hold ${holdId} not found`);
        }
        // TASK lists no HOLD_EXPIRED for DELETE, so an expired hold is "not active" too.
        const message =
          state.status === 'confirmed' || state.status === 'cancelled'
            ? `Hold ${holdId} is already ${state.status}`
            : `Hold ${holdId} has expired`;
        throw new ApiError(409, 'HOLD_NOT_ACTIVE', message);
      }

      await releaseHoldSeats(client, this.holdsRepository, holdId, 'cancelled');

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

// "Seat B-4-7 is not free", "Seats B-4-7 and B-4-8 are not free",
// "Seats B-4-7, B-4-8 and B-4-9 are not free".
function seatsNotFreeMessage(seatIds: string[]): string {
  if (seatIds.length === 1) {
    return `Seat ${seatIds[0]} is not free`;
  }
  const allButLast = seatIds.slice(0, -1).join(', ');
  return `Seats ${allButLast} and ${seatIds[seatIds.length - 1]} are not free`;
}
