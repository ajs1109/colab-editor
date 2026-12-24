import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import { ResetPasswordForm } from './ResetPasswordForm';

export const metadata: Metadata = { title: 'Choose a new password', robots: { index: false } };

export default async function ResetPasswordPage() {
  // The emailed link goes through /auth/callback, which signs the user in.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/auth/auth-error?reason=expired');

  return (
    <div className="flex items-center justify-center h-minus-135">
      <ResetPasswordForm />
    </div>
  );
}
