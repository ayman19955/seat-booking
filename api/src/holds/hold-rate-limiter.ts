import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { ApiError } from '../common/api-error';
import { REDIS } from '../redis/redis.module';

// R8: at most 10 hold requests per user in any 60 seconds, counted across both API instances.
const HOLD_LIMIT = 10;
const WINDOW_MS = 60_000;

// A sliding window: a sorted set per user holds the time of each counted request.
// Redis runs the whole script as one step, with no other command in between,
// so two requests (from either API instance) can never both pass the same count check.
const SLIDING_WINDOW_SCRIPT = `
-- KEYS[1] = 'rate:holds:<userId>'   ARGV[1] = limit (10)   ARGV[2] = window ms (60000)   ARGV[3] = unique member (uuid)

-- Redis's own clock in ms: the same clock for both API instances.
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

-- Forget requests that are 60 seconds old or older.
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[2]))

-- Fewer than 10 left in the window: count this request and let it through.
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, ARGV[3])
  -- The key disappears by itself after a quiet minute.
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return {1, 0}
end

-- Over the limit (not counted): ms until the oldest request leaves the window.
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {0, tonumber(oldest[2]) + tonumber(ARGV[2]) - now}
`;

// Like Laravel's `throttle` middleware: HoldsController calls check() before anything else.
// It talks to Redis, not SQL, so it sits outside the controller / service / repository layers.
@Injectable()
export class HoldRateLimiter {
  private readonly logger = new Logger(HoldRateLimiter.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  // Returns when the request may go on; throws 429 RATE_LIMITED when it may not,
  // and 503 SERVICE_UNAVAILABLE when Redis doesn't answer (we never skip the limit).
  async check(userId: string): Promise<void> {
    let reply: [allowed: number, retryAfterMs: number];
    try {
      reply = (await this.redis.eval(
        SLIDING_WINDOW_SCRIPT,
        1,
        `rate:holds:${userId}`,
        HOLD_LIMIT,
        WINDOW_MS,
        randomUUID(), // unique, so two requests in the same millisecond are both counted
      )) as [number, number];
    } catch (error) {
      this.logger.warn(`Rate limit check failed: ${String(error)}`);
      throw new ApiError(
        503,
        'SERVICE_UNAVAILABLE',
        'The service is temporarily unavailable. Try again shortly.',
      );
    }

    const [allowed, retryAfterMs] = reply;
    if (allowed === 1) {
      return;
    }

    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    throw new ApiError(
      429,
      'RATE_LIMITED',
      `Too many hold requests. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
      { retryAfterSeconds: seconds },
      { 'Retry-After': String(seconds) },
    );
  }
}
