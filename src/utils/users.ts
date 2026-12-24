import { createClient } from '../lib/apiClient';
import { PUBLIC_USER_COLUMNS, type IUser, type PublicUser } from '@/types/user';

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

  async updateProfile(
    userId: string,
    updates: Partial<Pick<IUser, 'name' | 'description' | 'avatar' | 'links'>>
  ) {
    const { error } = await supabase
      .from('users')
      .update(updates)
      .eq('id', userId);

    if (error) throw error;

    // Update auth user metadata if avatar or name changed
    const metadata: { avatar_url?: string; full_name?: string } = {};

    if (updates.avatar !== undefined) {
      metadata.avatar_url = updates.avatar;
    }

    if (updates.name !== undefined) {
      metadata.full_name = updates.name;
    }

    if (Object.keys(metadata).length > 0) {
      const { error: authError } = await supabase.auth.updateUser({
        data: metadata,
      });

      if (authError) {
        console.error('Failed to update auth user metadata:', authError);
      }
    }
  },
};
