// Supabase client for server components, route handlers and server actions. It reads
// the session from the cookies, so queries run as the signed-in user (or as anon).
//
// Not a "use server" module: that would expose createClient itself as a server action.
import 'server-only';

import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export const createClient = async () => {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Server components cannot set cookies. The middleware refreshes the
            // session instead.
          }
        },
      },
    }
  );
};
