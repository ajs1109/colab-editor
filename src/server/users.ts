// Reads of user profiles. Email addresses are never readable through the API; your
// own comes from the auth session.
import 'server-only';

import { createClient } from '@/utils/supabase/server';
import { PUBLIC_USER_COLUMNS, type IUser, type PublicUser } from '@/types/user';
import { currentUsername, isUuid } from './access';

/** The signed-in user's profile and email. Null if signed out or without a profile row. */
export async function getMyProfile(): Promise<IUser | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data, error } = await supabase
    .from('users')
    .select(PUBLIC_USER_COLUMNS)
    .eq('id', user.id)
    .maybeSingle();
  if (error) throw error;
  return data && { ...(data as unknown as PublicUser), email: user.email ?? '' };
}

export type ProfileLookup =
  | { status: 'found'; profile: PublicUser; isOwnProfile: boolean }
  | { status: 'renamed'; username: string }
  | { status: 'missing' };

/** Anyone's public profile by username. An old name gives the present one. */
export async function getPublicProfile(username: string): Promise<ProfileLookup> {
  const supabase = await createClient();
  const [{ data, error }, { data: auth }] = await Promise.all([
    supabase.from('users').select(PUBLIC_USER_COLUMNS).eq('name', username.toLowerCase()).maybeSingle(),
    supabase.auth.getUser(),
  ]);
  if (error) throw error;
  if (data) {
    const profile = data as unknown as PublicUser;
    return { status: 'found', profile, isOwnProfile: auth.user?.id === profile.id };
  }
  const current = await currentUsername(supabase, username);
  return current ? { status: 'renamed', username: current } : { status: 'missing' };
}

/** The username of an account, or null if there is none or none was chosen yet. */
export async function getUsername(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.from('users').select('name').eq('id', id).maybeSingle();
  if (error) throw error;
  return data?.name || null;
}
