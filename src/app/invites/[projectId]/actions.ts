'use server';

import { redirect } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';

/**
 * Accepts or declines the signed-in user's own invitation. The database takes the user
 * from the session, so the project id is all a caller can choose.
 */
export async function respondToInvite(projectId: string, accept: boolean) {
  const supabase = await createClient();
  const { error } = await supabase.rpc('respond_to_invite', {
    p_project_id: projectId,
    p_accept: accept,
  });

  const page = `/invites/${encodeURIComponent(projectId)}`;
  // Without a pending invitation (answered in another tab, or withdrawn) the page
  // itself shows what is the case now.
  if (error && error.code !== 'PT404') {
    console.error('Could not answer the invitation:', error);
    redirect(`${page}?error=1`);
  }
  redirect(accept || error ? page : '/projects');
}
