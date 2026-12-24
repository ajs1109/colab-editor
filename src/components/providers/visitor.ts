import 'server-only';

import { cache } from 'react';
import { PUBLIC_USER_COLUMNS } from '@/types/user';
import { createClient } from '@/utils/supabase/server';

/** Whoever is looking at the page, as far as the header has to know. Only for display. */
export interface Visitor {
  id: string;
  email: string;
  /** Null if it couldn't be loaded. */
  profile: IUser | null;
}

/** The signed-in visitor, or null. Never throws: the header is on every page. */
export const getVisitor = cache(async (): Promise<Visitor | null> => {
  const supabase = await createClient();
  // The middleware has just refreshed the session. With asymmetric keys this needs no request.
  const { data } = await supabase.auth.getClaims();
  if (!data) return null;
  const { sub: id, email = '' } = data.claims;

  const profile = await supabase.from('users').select(PUBLIC_USER_COLUMNS).eq('id', id).maybeSingle();
  if (profile.error) console.error('Could not load the profile for the header:', profile.error.message);
  return { id, email, profile: profile.data && ({ ...(profile.data as object), email } as IUser) };
});
