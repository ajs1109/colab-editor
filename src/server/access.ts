// The way into a repository for everything on the server that reads one.
//
// The other modules here take an OpenRepo, not a username or an id, so access has
// always been checked before anything is loaded. Row-level security backs this up.
import 'server-only';

import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { REQUEST_PATH_HEADER } from '@/utils/request-path';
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

/** The present name of whoever gave up `oldName`, or null. Also null while someone has it. */
export async function currentUsername(supabase: SupabaseClient, oldName: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('current_username', { p_old_name: oldName });
  // Without the answer the visitor gets the 404 page they would have got anyway.
  if (error) console.error('Could not look up an old username:', error.message);
  return data || null;
}

/** `path` with its first segment, a username, replaced; the rest and the query are kept. */
export function withUsername(path: string, username: string): string {
  return `/${encodeURIComponent(username)}${path.replace(/^\/[^/?]*/, '')}`;
}

/**
 * For repository pages: if `promise` fails with a RepoError 404, shows the 404 page, or
 * goes to the same page under the owner's present name if the address has an old one.
 */
export async function orNotFound<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (!(error instanceof RepoError && error.status === 404)) throw error;
    const path = (await headers()).get(REQUEST_PATH_HEADER);
    const current = path && (await currentUsername(await createClient(), decodeParam(path.split(/[/?]/)[1])));
    // Not permanent: browsers would remember it even after someone else takes the name.
    if (path && current) redirect(withUsername(path, current));
    notFound();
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
