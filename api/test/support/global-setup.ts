import { API_URL } from './env';

// Runs once before all integration tests. If the stack isn't running,
// stop at once with one clear message instead of every test failing on its own.
export default async function globalSetup() {
  let status: number | undefined;
  try {
    const response = await fetch(`${API_URL}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    status = response.status;
  } catch {
    status = undefined;
  }

  if (status !== 200) {
    throw new Error(
      `Stack not reachable at ${API_URL}/health (got ${status ?? 'no response'}). ` +
        'Start it first: docker compose up -d --build',
    );
  }
}
