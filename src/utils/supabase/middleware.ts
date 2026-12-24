import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { REQUEST_PATH_HEADER } from '@/utils/request-path';
import { decideRoute, needsUsernameLookup } from './route-access';


/** Refreshes the session cookies and applies the rules in route-access.ts. */
export async function updateSession(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Always set, so that it can't be supplied from outside.
  request.headers.set(REQUEST_PATH_HEADER, pathname + search);
  let passThrough = NextResponse.next({ request });
  // Set when Supabase refreshed or cleared the session. Whatever we answer has to carry
  // it, or the browser keeps a refresh token that has already been used.
  let applySession = (_response: NextResponse) => {};

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          // Later code in this request must see the new cookies too.
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          passThrough = NextResponse.next({ request });

          const applyEarlier = applySession;
          applySession = (response) => {
            applyEarlier(response);
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
            // Stops caches from storing a response that carries a session.
            Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
          };
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let hasUsername: boolean | null = null;
  if (user && needsUsernameLookup(pathname)) {
    const { data, error } = await supabase
      .from('users')
      .select('name')
      .eq('id', user.id)
      .maybeSingle();
    if (error) console.error('Could not look up the username:', error.message);
    else hasUsername = !!data?.name?.trim();
  }

  const decision = decideRoute({
    method: request.method,
    pathname,
    search,
    signedIn: !!user,
    hasUsername,
  });

  let response = passThrough;
  if (decision.action === 'unauthorized') {
    response = NextResponse.json({ error: 'You must be signed in' }, { status: 401 });
  } else if (decision.action === 'redirect') {
    response = NextResponse.redirect(new URL(decision.to, request.url));
  }
  applySession(response);
  return response;
}
