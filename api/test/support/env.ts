// Where the integration tests find the running stack.
// The defaults are the ports docker compose publishes on your machine.
// Inside the "tools" container, docker-compose.yml sets the in-network addresses instead.
export const API_URL = process.env.API_URL ?? 'http://localhost:8080';
export const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgres://booking:booking@localhost:5433/booking';
export const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6380';
