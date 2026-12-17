import { Redis } from 'ioredis';
import { REDIS_URL } from './env';

// One Redis client per test file (crash flags, worker boot markers).
// It connects as soon as a test file imports it; that file quits it in afterAll: `afterAll(() => redis.quit())`.
export const redis = new Redis(REDIS_URL);
