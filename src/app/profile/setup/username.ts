// Username rules, for /profile/setup, the profile page and PATCH /api/profile. The database
// enforces the same rules (docs/wave1-contract.md, "Names", 0006_storage.sql and
// 0009_limits.sql); this only gives quicker, friendlier answers.
import type { SupabaseClient } from '@supabase/supabase-js';

export const USERNAME_RULES =
  '3-20 characters: lowercase letters, numbers, underscores and hyphens.';

const TAKEN = 'This username is already taken.';
const RESERVED = 'This username is reserved. Please choose another one.';
const ON_HOLD =
  'Someone else gave up this username recently, so it is not available yet. Please choose another one.';
const TOO_MANY_CHANGES =
  'You have changed your username too many times recently. You can change it again within 30 days.';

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
  const [taken, reserved, onHold] = await Promise.all([
    supabase.from('users').select('id').eq('name', name).limit(1),
    supabase.from('reserved_names').select('name').eq('name', name).limit(1),
    supabase.rpc('username_on_hold', { p_name: name }),
  ]);
  if (taken.data?.length) return TAKEN;
  if (reserved.data?.length) return RESERVED;
  if (onHold.data) return ON_HOLD;
  return taken.error || reserved.error || onHold.error ? undefined : null;
}

/** The answer for a database error that is about the username, or null for any other. */
export function usernameDatabaseError(error: {
  code?: string;
  message: string;
}): { status: number; error: string } | null {
  switch (error.code) {
    case '23505':
      return { status: 409, error: TAKEN };
    case 'PT409':
      return { status: 409, error: error.message.includes('on hold') ? ON_HOLD : RESERVED };
    case 'PT400':
      return { status: 400, error: `This username is not valid. Use ${USERNAME_RULES}` };
    case 'PT429':
      return { status: 429, error: TOO_MANY_CHANGES };
    default:
      return null;
  }
}
