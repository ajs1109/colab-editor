/** A failed request to our own API, with a message for the user. */
export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** Sends JSON to our own API and returns the answer. Throws ApiError if it fails. */
export async function sendJson<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0);
  }
  const answer = await response.json().catch(() => null);
  if (response.ok && answer) return answer as T;
  const message = response.status < 500 && typeof answer?.error === 'string' ? answer.error : null;
  throw new ApiError(message ?? 'Something went wrong. Please try again.', response.status);
}

/** The text to show for anything thrown by the functions above. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}
