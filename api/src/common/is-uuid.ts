// True when `value` looks like a UUID (8-4-4-4-12 hex digits).
// Hold ids are UUIDs. A service checks the id first, so a malformed one gets the
// matching 404 instead of reaching PostgreSQL, which would reject it with an error (a 500).
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
