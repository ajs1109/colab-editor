import type { ProfilePatch } from '@/app/profile/validation';
import { createClient } from '../lib/apiClient';
import { PUBLIC_USER_COLUMNS, type IUser, type IUserLink, type PublicUser } from '@/types/user';
import { sendJson } from './api';

export type { IUser, PublicUser };

const supabase = createClient();

export const users = {
  async getUser(id: string): Promise<PublicUser | null> {
    const { data, error } = await supabase
      .from('users')
      .select(PUBLIC_USER_COLUMNS)
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    return data as unknown as PublicUser | null;
  },
};

export interface SavedProfile {
  name: string | null;
  description: string | null;
  links: IUserLink[] | null;
  avatar: string | null;
}

/** Changes the signed-in user's own profile and returns it. Throws ApiError. */
export async function saveProfile(patch: ProfilePatch): Promise<SavedProfile> {
  const { profile } = await sendJson<{ profile: SavedProfile }>('PATCH', '/api/profile', patch);
  return profile;
}
