import { API_URL } from './env';

export type ApiResponse = {
  status: number;
  headers: Headers;
  body: any; // parsed JSON, or null when the response has no JSON body
  text: string; // the raw response text, for "identical response" checks
};

// One HTTP request through nginx, like a real client.
// A string body is sent as-is (to test malformed JSON); anything else is sent as JSON.
export async function call(
  method: string,
  path: string,
  options: {
    userId?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.userId !== undefined) {
    headers['X-User-Id'] = options.userId;
  }

  let requestBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    requestBody =
      typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);
  }

  const response = await fetch(API_URL + path, {
    method,
    headers,
    body: requestBody,
  });

  const text = await response.text();
  let body: any = null;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    body = null;
  }

  return { status: response.status, headers: response.headers, body, text };
}
