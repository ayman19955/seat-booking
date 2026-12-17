import { Pool } from 'pg';
import { DATABASE_URL } from './env';

// One pool per test file, for setting up state and checking results with SQL.
// Each test file that imports it ends it in afterAll: `afterAll(() => db.end())`.
export const db = new Pool({ connectionString: DATABASE_URL, max: 5 });
