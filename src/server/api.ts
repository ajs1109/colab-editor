// Shared by the route handlers for repository settings, members and invitations.
import 'server-only';

import { NextResponse } from 'next/server';
import { RepoError } from '@/utils/supabase/repo-files';

export function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

/** The JSON object in the request's body. Throws RepoError 400 if there is none. */
export async function readObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new RepoError('Invalid JSON body', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RepoError('Expected a JSON object', 400);
  }
  return body as Record<string, unknown>;
}

/** The answer for a failed request. Errors from 500 up are logged, not sent. */
export function failure(action: string, error: unknown) {
  if (error instanceof RepoError && error.status < 500) return errorResponse(error.message, error.status);
  console.error(`Failed to ${action}:`, error);
  return errorResponse('Internal server error', 500);
}

/** For errors our database functions raise on purpose: our own words for each status. */
export function knownError(error: { code?: string }, messages: Record<string, string>): RepoError {
  const message = messages[error.code ?? ''];
  return message
    ? new RepoError(message, Number(error.code!.slice(2)))
    : new RepoError('Internal server error', 500, { cause: error });
}
