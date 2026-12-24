import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { authNextPath, postSignInPath } from '../flow';
import { authErrorReason } from '../error-reasons';

// Every email link (confirm, reset password) and OAuth sign-in lands here with a
// one-time code, which is exchanged for a session cookie.
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);

  const fail = (error: { code?: string | null; message?: string | null }) => {
    console.error('Auth callback failed:', error.code, error.message);
    const url = new URL('/auth/auth-error', origin);
    url.searchParams.set('reason', authErrorReason(error.code));
    return NextResponse.redirect(url);
  };

  try {
    const code = searchParams.get('code');
    if (!code) {
      // Expired links and cancelled OAuth sign-ins come back with an error instead.
      return fail({
        code: searchParams.get('error_code') ?? searchParams.get('error'),
        message: searchParams.get('error_description') ?? 'No code provided',
      });
    }

    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail(error);

    const next = authNextPath(searchParams.get('next'));
    const path = await postSignInPath(supabase, data.user.id, next);
    return NextResponse.redirect(new URL(path, origin));
  } catch (error) {
    return fail({ message: error instanceof Error ? error.message : String(error) });
  }
}
