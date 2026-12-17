// Reads the environment once, when this file is first imported.
// Every process (API, workers, seed) uses this one object instead of reading process.env itself.
//
// The URL defaults point at the ports docker compose publishes on the host (5433, 6380),
// so `npm run start:dev` on your machine talks to the databases running in Docker.
// Inside Docker, docker-compose.yml always sets DATABASE_URL and REDIS_URL.

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `Environment variable ${name} must be a positive integer, got "${raw}"`,
    );
  }
  return value;
}

export const config = {
  port: readPositiveInt('PORT', 3000),
  instanceName: process.env.INSTANCE_NAME ?? 'local',
  // Which worker process this is (worker-1 or worker-2), for its logs.
  workerName: process.env.WORKER_NAME ?? 'local-worker',
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgres://booking:booking@localhost:5433/booking',
  dbPoolSize: readPositiveInt('DB_POOL_SIZE', 20),
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6380',
};
