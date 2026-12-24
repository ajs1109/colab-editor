// Reads of user profiles. Email addresses are never readable through the API; your
// own comes from the auth session.
import 'server-only';

import { createClient } from '@/utils/supabase/server';
import { PUBLIC_USER_COLUMNS, type IUser, type PublicUser } from '@/types/user';
import { isUuid } from './access';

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

/** Anyone's public profile. Null if there is none, or no username was chosen yet. */
export async function getPublicProfile(
  id: string
): Promise<{ profile: PublicUser; isOwnProfile: boolean } | null> {
  if (!isUuid(id)) return null;

  const supabase = await createClient();
  const [{ data, error }, { data: auth }] = await Promise.all([
    supabase.from('users').select(PUBLIC_USER_COLUMNS).eq('id', id).maybeSingle(),
    supabase.auth.getUser(),
  ]);
  if (error) throw error;
  if (!data) return null;

  const profile = data as unknown as PublicUser;
  return profile.name ? { profile, isOwnProfile: auth.user?.id === profile.id } : null;
}
