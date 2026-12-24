// Username rules for /profile/setup. The database enforces the same rules
// (docs/wave1-contract.md, "Names"); this only gives quicker, friendlier answers.
import type { SupabaseClient } from '@supabase/supabase-js';

export const USERNAME_RULES =
  '3-20 characters: lowercase letters, numbers, underscores and hyphens.';

const TAKEN = 'This username is already taken.';
const RESERVED = 'This username is reserved. Please choose another one.';

export function normalizeUsername(input: string): string {
  return input.trim().toLowerCase();
}

/** What is wrong with a normalized username, or null if its format is fine. */
export function usernameFormatError(name: string): string | null {
  if (name.length < 3) return 'Username must be at least 3 characters long.';
  if (name.length > 20) return 'Username must be at most 20 characters long.';
  if (!/^[a-z0-9_-]+$/.test(name)) {
    return 'Username can only contain letters, numbers, underscores and hyphens.';
  }
  return null;
}

/**
 * Looks the name up as a hint while typing: an error text, null if it is free, or
 * undefined if that can't be told right now (saving still gives the final answer).
 */
export async function usernameAvailabilityError(
  supabase: SupabaseClient,
  name: string
): Promise<string | null | undefined> {
  const [taken, reserved] = await Promise.all([
    supabase.from('users').select('id').eq('name', name).limit(1),
    supabase.from('reserved_names').select('name').eq('name', name).limit(1),
  ]);
  if (taken.data?.length) return TAKEN;
  if (reserved.data?.length) return RESERVED;
  return taken.error || reserved.error ? undefined : null;
}

export type SaveUsernameResult =
  | { status: 'saved' }
  | { status: 'signed-out' }
  | { status: 'error'; message: string };

export async function saveUsername(
  supabase: SupabaseClient,
  name: string
): Promise<SaveUsernameResult> {
  const formatError = usernameFormatError(name);
  if (formatError) return { status: 'error', message: formatError };

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { status: 'signed-out' };

  const { data, error } = await supabase
    .from('users')
    .update({ name, updated_at: new Date().toISOString() })
    .eq('id', user.id)
    .select('id');

  if (error) {
    console.error('Could not save the username:', error);
    return { status: 'error', message: usernameSaveError(error.code) };
  }
  // An update that matches no row is not an error for PostgREST.
  if (!data?.length) {
    return {
      status: 'error',
      message: 'Your profile could not be found. Please contact support.',
    };
  }
  return { status: 'saved' };
}

function usernameSaveError(code: string | undefined): string {
  switch (code) {
    case '23505':
      return TAKEN;
    case 'PT409':
      return RESERVED;
    case 'PT400':
      return `This username is not valid. Use ${USERNAME_RULES}`;
    default:
      return 'Could not save your username. Please try again.';
  }
}
