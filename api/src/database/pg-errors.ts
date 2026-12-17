import { DatabaseError } from 'pg';

// PostgreSQL's error code for "a unique constraint or unique index was violated".
export const UNIQUE_VIOLATION = '23505';

// Names from the migrations. PostgreSQL puts the violated index's name in the error,
// so a service can tell which rule was broken.
export const HOLDS_ONE_ACTIVE_PER_USER = 'holds_one_active_per_user'; // R2 → ACTIVE_HOLD_EXISTS
export const WAITLIST_ONE_WAITING_PER_USER_SECTION =
  'waitlist_one_waiting_per_user_section'; // → ALREADY_ON_WAITLIST

// True when `error` is a unique violation on exactly this constraint or index.
// Repositories let database errors pass through; the service catches them and uses this
// to decide which API error to answer.
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    error instanceof DatabaseError &&
    error.code === UNIQUE_VIOLATION &&
    error.constraint === constraint
  );
}
