// The way into a repository for everything on the server that reads one.
//
// The other modules here take an OpenRepo, not a username or an id, so access has
// always been checked before anything is loaded. Row-level security backs this up.
import 'server-only';

import { notFound } from 'next/navigation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/server';
import { getRepoAccess, RepoError, type RepoAccess } from '@/utils/supabase/repo-files';

export interface OpenRepo {
  supabase: SupabaseClient;
  access: RepoAccess;
}

/**
 * Opens a repository as the current visitor. Throws RepoError 404 if it doesn't exist
 * or the visitor may not read it; the two look the same on purpose.
 */
export async function openRepo(username: string, repo: string): Promise<OpenRepo> {
  const supabase = await createClient();
  const access = await getRepoAccess(supabase, username, repo);
  if (!access.permissions.read) throw new RepoError('Repository not found', 404);
  return { supabase, access };
}

/** For pages: shows the 404 page if `promise` fails with a RepoError 404. */
export async function orNotFound<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof RepoError && error.status === 404) notFound();
    throw error;
  }
}

/** Page params are still URL-encoded, unlike those of route handlers. */
export function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Postgres rejects a malformed uuid with an error, so check before querying. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
