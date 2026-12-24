// app/api/repo/[username]/[repo]/route.ts
import { NextResponse } from 'next/server';
import { validateDescription, validateProjectName } from '@/app/new-project/validation';
import { openRepo } from '@/server/access';
import { errorResponse, failure, readObject } from '@/server/api';
import { repoPath } from '@/utils/projects';
import { RepoError } from '@/utils/supabase/repo-files';

interface Context {
  params: Promise<{ username: string; repo: string }>;
}

const DUPLICATE = 'The owner already has a project with this name';

function parseChanges(body: Record<string, unknown>) {
  const { name, description, isPublic, closed } = body;
  if (
    (name !== undefined && typeof name !== 'string') ||
    (description !== undefined && typeof description !== 'string') ||
    (isPublic !== undefined && typeof isPublic !== 'boolean') ||
    (closed !== undefined && typeof closed !== 'boolean')
  ) {
    throw new RepoError(
      'Expected { name?: string, description?: string, isPublic?: boolean, closed?: boolean }',
      400
    );
  }
  const invalid =
    (name !== undefined && validateProjectName(name)) ||
    (description !== undefined && validateDescription(description));
  if (invalid) throw new RepoError(invalid, 400);

  const changes = {
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description: description.trim() }),
    ...(isPublic !== undefined && { is_public: isPublic }),
    ...(closed !== undefined && { closed }),
  };
  if (!Object.keys(changes).length) throw new RepoError('Nothing to change', 400);
  return changes;
}

/** Changes the repository's settings and returns its URL, which a new name changes. */
export async function PATCH(req: Request, { params }: Context) {
  try {
    const { username, repo } = await params;
    const { supabase, access } = await openRepo(username, repo);
    if (!access.userId) return errorResponse('You must be signed in', 401);
    if (!access.permissions.admin) return errorResponse('Only admins can change the settings', 403);

    const { data, error } = await supabase
      .from('projects')
      .update({ ...parseChanges(await readObject(req)), updated_at: new Date().toISOString() })
      .eq('id', access.projectId)
      .select('name');
    if (error) {
      // PT4xx come from the trigger that checks names, 23505 from the unique index.
      if (error.code === 'PT400') return errorResponse('That project name is not allowed', 400);
      if (error.code === 'PT409' || error.code === '23505') return errorResponse(DUPLICATE, 409);
      throw error;
    }
    // Row-level security hides rows the caller may not update; that isn't an error.
    if (!data?.length) return errorResponse('Only admins can change the settings', 403);

    const owner = await supabase.from('users').select('name').eq('id', access.ownerId).maybeSingle();
    return NextResponse.json({ url: repoPath(owner.data?.name ?? username, data[0].name) });
  } catch (error) {
    return failure('change repository settings', error);
  }
}

/** Deletes the repository with everything in it. The body has to repeat its name. */
export async function DELETE(req: Request, { params }: Context) {
  try {
    const { username, repo } = await params;
    const { supabase, access } = await openRepo(username, repo);
    if (!access.userId) return errorResponse('You must be signed in', 401);
    if (access.userId !== access.ownerId) return errorResponse('Only the owner can delete this project', 403);

    const { confirm } = await readObject(req);
    // openRepo found the project under exactly this name.
    if (confirm !== repo) return errorResponse('Type the name of the project to confirm', 400);

    const { data, error } = await supabase.from('projects').delete().eq('id', access.projectId).select('id');
    if (error) throw error;
    if (!data?.length) return errorResponse('Only the owner can delete this project', 403);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure('delete repository', error);
  }
}
