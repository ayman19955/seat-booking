import type { QueryResult, QueryResultRow } from 'pg';

// What every repository method takes as its first parameter, `db`.
// The service passes the pool for a single read, or its client inside a transaction:
// both have this query() method, so the repository works the same either way.
export interface Queryable {
  query<R extends QueryResultRow = any>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}
