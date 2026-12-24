// Calls one of our own route handlers from the browser.

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

const GENERIC = 'Something went wrong. Please try again.';

/** Never throws. `error` is a sentence to show; `status` is 0 if there was no answer. */
export async function apiRequest<T = { ok: true }>(
  method: 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown
): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      ...(body !== undefined && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    return { ok: false, status: 0, error: 'Could not reach the server. Check your connection and try again.' };
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return { ok: true, data };
  if (res.status === 401) {
    return { ok: false, status: 401, error: 'You have been signed out. Sign in again, then retry.' };
  }
  const error = res.status < 500 && typeof data?.error === 'string' ? data.error : GENERIC;
  return { ok: false, status: res.status, error };
}
