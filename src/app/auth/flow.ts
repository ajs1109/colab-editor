// Where to send people during sign-in, sign-up and password reset.
// No client or server-only imports: used by both sides.
import type { SupabaseClient } from '@supabase/supabase-js';
import { safeRedirectPath } from '@/lib/utils';

export const DEFAULT_NEXT = '/projects';
export const RESET_PASSWORD_PATH = '/auth/reset-password';

/** The `next` query parameter as a same-origin path that is safe to redirect to. */
export function authNextPath(next: string | string[] | null | undefined): string {
  const path = safeRedirectPath(Array.isArray(next) ? next[0] : next, DEFAULT_NEXT);
  // URL parsers drop tabs and newlines, so "/\t/evil.com" would become "//evil.com".
  return /[\u0000-\u001f\u007f\\]/.test(path) ? DEFAULT_NEXT : path;
}

/** `path` carrying `next` along, left out when it is just the default. */
export function withNext(path: string, next: string): string {
  return next === DEFAULT_NEXT ? path : `${path}?next=${encodeURIComponent(next)}`;
}

/** Absolute URL that emails and OAuth providers send the user back to. */
export function callbackUrl(origin: string, next: string): string {
  return `${origin}${withNext('/auth/callback', next)}`;
}

/** Where a user who has just signed in goes: choose a username first, then `next`. */
export async function postSignInPath(
  supabase: SupabaseClient,
  userId: string,
  next: string
): Promise<string> {
  // Someone resetting a password sets it first; the username can wait.
  if (next === RESET_PASSWORD_PATH) return next;

  const { data, error } = await supabase
    .from('users')
    .select('name')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    // Not worth blocking the sign-in: the middleware also sends users to setup.
    console.error('Could not look up the username:', error.message);
    return next;
  }
  return data?.name?.trim() ? next : withNext('/profile/setup', next);
}
