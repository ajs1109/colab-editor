// app/api/repo/[username]/[repo]/members/route.ts
import { NextResponse } from 'next/server';
import { sendInviteEmail, type EmailResult } from '@/emails/send-invite';
import { openRepo } from '@/server/access';
import { errorResponse, failure, knownError, readObject } from '@/server/api';
import { isMemberRole } from '@/server/members';

/**
 * Invites someone by username or email. `email` in the answer says what became of the
 * email: 'sent', 'failed', 'not_configured', or 'none' for an invitation by username,
 * which only shows up in the app.
 *
 * The answer never depends on whether an address has an account.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ username: string; repo: string }> }
) {
  try {
    const { username: ownerName, repo } = await params;
    const { supabase, access } = await openRepo(ownerName, repo);
    if (!access.userId) return errorResponse('You must be signed in', 401);
    if (!access.permissions.admin) return errorResponse('Only admins can invite people', 403);

    const { username, email, role } = await readObject(req);
    const target = username ?? email;
    if (
      typeof target !== 'string' ||
      !target.trim() ||
      target.includes('\0') ||
      (username !== undefined && email !== undefined) ||
      !isMemberRole(role)
    ) {
      return errorResponse("Expected { username or email: string, role: 'read' | 'write' | 'admin' }", 400);
    }
    const byEmail = username === undefined;

    const { data: id, error } = await supabase.rpc('invite_member', {
      p_project_id: access.projectId,
      p_username: byEmail ? null : target,
      p_email: byEmail ? target : null,
      p_role: role,
    });
    if (error) {
      throw knownError(error, {
        PT400: byEmail
          ? 'Enter one valid email address that is not your own'
          : 'The owner of the project is already a member',
        PT401: 'You must be signed in',
        PT403: 'Only admins can invite people',
        PT404: byEmail ? 'Repository not found' : 'There is no user with this name',
        PT409: byEmail
          ? 'This address has already been invited'
          : 'This person is already a member or has already been invited',
        PT429: 'Too many invitations have been sent. Try again later.',
      });
    }

    let result: EmailResult | 'none' = 'none';
    if (byEmail) {
      const [inviter, owner] = await Promise.all(
        [access.userId, access.ownerId].map((userId) =>
          supabase.from('users').select('name').eq('id', userId).maybeSingle()
        )
      );
      result = await sendInviteEmail({
        to: target.trim().toLowerCase(), // as invite_member checked it
        projectId: access.projectId,
        inviter: inviter.data?.name ?? null,
        owner: owner.data?.name ?? null,
        project: access.name,
      });
    }
    return NextResponse.json({ id, email: result }, { status: 201 });
  } catch (error) {
    return failure('invite a member', error);
  }
}
