import {
  RESET_PASSWORD_PATH,
  authNextPath,
  callbackUrl,
  postSignInPath,
} from '@/app/auth/flow';
import { useAccessStore } from '@/stores/useAccessStore';
import { supabase } from '../lib/apiClient';
import { revealsAccount, revealsAccountOnReset } from './auth-errors';

// The public.users row is created by a database trigger on auth.users
// (supabase/migrations/0005_auth_user_trigger.sql), never from here.
//
// None of these functions tell the caller whether an email address has an account.

export const auth = {
  /**
   * Email & password sign-up. `redirectTo` is null when the user has to confirm
   * their email first, which is also the answer for an address that is already
   * registered. (Supabase reports those as a user with an empty `identities` list,
   * or as an error; neither may be shown.)
   */
  async signUp(
    email: string,
    password: string,
    next?: string
  ): Promise<{ redirectTo: string | null }> {
    const nextPath = authNextPath(next);
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { emailRedirectTo: callbackUrl(location.origin, nextPath) },
    });

    if (error) {
      if (revealsAccount(error)) return { redirectTo: null };
      throw error;
    }

    // There is only a session when email confirmation is turned off.
    if (!data.session) return { redirectTo: null };
    return {
      redirectTo: await postSignInPath(supabase, data.session.user.id, nextPath),
    };
  },

  /** Email & password sign-in. */
  async signIn(
    email: string,
    password: string,
    next?: string
  ): Promise<{ redirectTo: string }> {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw error;
    return {
      redirectTo: await postSignInPath(supabase, data.user.id, authNextPath(next)),
    };
  },

  /** OAuth sign-in (Google, GitHub). Leaves the page. */
  async signInWithOAuth(provider: 'github' | 'google', next?: string) {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: callbackUrl(location.origin, authNextPath(next)) },
    });
    if (error) throw error;
    return data;
  },

  async signOut() {
    const { error } = await supabase.auth.signOut();
    useAccessStore.getState().reset();
    if (error) throw { message: error.message, status: error.status };
  },

  /** Emails a reset link if the address has an account. Resolves the same way if not. */
  async resetPasswordRequest(email: string): Promise<void> {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: callbackUrl(location.origin, RESET_PASSWORD_PATH),
    });
    if (error && !revealsAccountOnReset(error)) throw error;
  },

  /** Sets a new password for the signed-in user (the reset link signs them in). */
  async resetPassword(newPassword: string): Promise<{ redirectTo: string }> {
    const { data, error } = await supabase.auth.updateUser({
      password: newPassword,
    });
    if (error) throw error;
    return {
      redirectTo: await postSignInPath(supabase, data.user.id, authNextPath(null)),
    };
  },
};
