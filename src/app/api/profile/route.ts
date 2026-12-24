// app/api/profile/route.ts
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { profilePatchSchema } from '@/app/profile/validation';
import { usernameDatabaseError } from '@/app/profile/setup/username';
import { AVATAR_BUCKET, ownAvatarFile } from '@/lib/avatar';
import { createClient } from '@/utils/supabase/server';

const ORPHAN_AGE = 60 * 60 * 1000;

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

// Changes the signed-in user's profile: any of { name, description, links, avatar }.
// `avatar` is the path of a file already uploaded to the avatars bucket ("<user id>/<file>"),
// or null to remove the picture. Answers { profile } with the saved values.
export async function PATCH(req: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return errorResponse('You must be signed in', 401);

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return errorResponse('Invalid JSON body', 400);
    }
    const parsed = profilePatchSchema.safeParse(body);
    if (!parsed.success) return errorResponse(parsed.error.issues[0].message, 400);

    const { avatar, links, description, ...rest } = parsed.data;
    const update: Record<string, unknown> = { ...rest, updated_at: new Date().toISOString() };
    if (description !== undefined) update.description = description || null;
    if (links) update.links = links.map((link) => ({ id: crypto.randomUUID(), ...link }));

    const bucket = supabase.storage.from(AVATAR_BUCKET);
    let previous: string | null = null;
    if (avatar !== undefined) {
      if (avatar !== null && !(await isUploaded(supabase, avatar, user.id))) {
        return errorResponse('Upload a picture first', 400);
      }
      const { data, error } = await supabase.from('users').select('avatar').eq('id', user.id).maybeSingle();
      if (error) throw error;
      previous = data?.avatar ?? null;
      update.avatar = avatar && bucket.getPublicUrl(avatar).data.publicUrl;
    }

    const { data: profile, error } = await supabase
      .from('users')
      .update(update)
      .eq('id', user.id)
      .select('name, description, links, avatar')
      .maybeSingle();
    if (error) {
      const known = parsed.data.name !== undefined && usernameDatabaseError(error);
      if (known) return errorResponse(known.error, known.status);
      throw error;
    }
    // An update that matches no row is not an error for PostgREST.
    if (!profile) return errorResponse('Your profile could not be found. Please contact support.', 404);

    if (avatar !== undefined) await removeOldAvatars(supabase, user.id, previous, avatar);
    return NextResponse.json({ profile });
  } catch (error) {
    console.error('Failed to update the profile', error);
    return errorResponse('Internal server error', 500);
  }
}

async function isUploaded(supabase: SupabaseClient, path: string, userId: string): Promise<boolean> {
  const file = ownAvatarFile(path, userId);
  if (!file) return false;
  const { data, error } = await supabase.storage.from(AVATAR_BUCKET).list(userId, { search: file });
  if (error) throw error;
  return data.some(({ name }) => name === file);
}

/**
 * Removes the picture that was replaced, and uploads that were never used. Those are left
 * alone for an hour: another tab may be about to save one. A failure only leaves files behind.
 */
async function removeOldAvatars(
  supabase: SupabaseClient,
  userId: string,
  previousUrl: string | null,
  current: string | null
) {
  const bucket = supabase.storage.from(AVATAR_BUCKET);
  try {
    const { data, error } = await bucket.list(userId, {
      sortBy: { column: 'created_at', order: 'asc' },
    });
    if (error) throw error;
    const unused = data
      .filter(({ name, created_at }) => {
        const path = `${userId}/${name}`;
        if (path === current || !ownAvatarFile(path, userId)) return false;
        return (
          bucket.getPublicUrl(path).data.publicUrl === previousUrl ||
          (!!created_at && Date.parse(created_at) < Date.now() - ORPHAN_AGE)
        );
      })
      .map(({ name }) => `${userId}/${name}`);
    if (!unused.length) return;
    const removed = await bucket.remove(unused);
    if (removed.error) throw removed.error;
  } catch (error) {
    console.error('Could not remove old avatars', error);
  }
}
