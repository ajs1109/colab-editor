// app/api/invites/[id]/route.ts
import { NextResponse } from 'next/server';
import { isUuid } from '@/server/access';
import { errorResponse, failure, knownError, readObject } from '@/server/api';
import { getJoinedProjectPath } from '@/server/members';
import { createClient } from '@/utils/supabase/server';

const NO_INVITATION = 'There is no pending invitation for you here. It may have been withdrawn.';

/**
 * Accepts or declines the caller's own invitation to the project `id`. The database takes
 * the person from the session. Accepting returns where to go next.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return errorResponse('You must be signed in', 401);

    const { accept } = await readObject(req);
    if (typeof accept !== 'boolean') return errorResponse('Expected { accept: boolean }', 400);
    if (!isUuid(id)) return errorResponse(NO_INVITATION, 404);

    const { error } = await supabase.rpc('respond_to_invite', { p_project_id: id, p_accept: accept });
    if (error) throw knownError(error, { PT401: 'You must be signed in', PT404: NO_INVITATION });

    // The answer is saved, so a failure from here on must not look like one.
    const url = accept ? await getJoinedProjectPath(supabase, id).catch(() => null) : null;
    return NextResponse.json({ ok: true, url: url ?? '/projects' });
  } catch (error) {
    return failure('answer an invitation', error);
  }
}
