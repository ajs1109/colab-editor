// app/api/repo/[username]/[repo]/members/[id]/route.ts
// `id` is that of the project_members row, for members and pending invitations alike.
import { NextResponse } from 'next/server';
import { openRepo } from '@/server/access';
import { errorResponse, failure, readObject } from '@/server/api';
import { findMembership, isMemberRole } from '@/server/members';

interface Context {
  params: Promise<{ username: string; repo: string; id: string }>;
}

/** Changes the role of a member or of a pending invitation. */
export async function PATCH(req: Request, { params }: Context) {
  try {
    const { username, repo, id } = await params;
    const opened = await openRepo(username, repo);
    const { supabase, access } = opened;
    if (!access.userId) return errorResponse('You must be signed in', 401);
    if (!access.permissions.admin) return errorResponse('Only admins can change roles', 403);

    const { role } = await readObject(req);
    if (!isMemberRole(role)) return errorResponse("Expected { role: 'read' | 'write' | 'admin' }", 400);

    const member = await findMembership(opened, id);
    if (member.user_id === access.ownerId) return errorResponse("The owner's role can't be changed", 403);

    const { data, error } = await supabase
      .from('project_members')
      .update({ role, updated_at: new Date().toISOString() })
      .eq('id', member.id)
      .select('id');
    if (error) throw error;
    // Row-level security hides rows the caller may not update; that isn't an error.
    if (!data?.length) return errorResponse('Only admins can change roles', 403);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure('change a role', error);
  }
}

/** Removes a member or cancels an invitation. Anyone but the owner can remove themselves. */
export async function DELETE(_req: Request, { params }: Context) {
  try {
    const { username, repo, id } = await params;
    const opened = await openRepo(username, repo);
    const { supabase, access } = opened;
    if (!access.userId) return errorResponse('You must be signed in', 401);

    const member = await findMembership(opened, id);
    if (member.user_id === access.ownerId) return errorResponse("The owner can't be removed", 403);
    if (member.user_id !== access.userId && !access.permissions.admin) {
      return errorResponse('Only admins can remove other people', 403);
    }

    const { data, error } = await supabase.from('project_members').delete().eq('id', member.id).select('id');
    if (error) throw error;
    if (!data?.length) return errorResponse('Only admins can remove other people', 403);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure('remove a member', error);
  }
}
