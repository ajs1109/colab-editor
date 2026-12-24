// app/api/repo/[username]/[repo]/commits/route.ts
import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createCommit, getRepoAccess, RepoChange, RepoError } from '@/utils/supabase/repo-files';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ACTIONS = ['create', 'update', 'delete', 'rename'];

function isRepoChange(value: any): value is RepoChange {
  if (!value || typeof value.path !== 'string' || !ACTIONS.includes(value.action)) return false;
  switch (value.action) {
    case 'create':
      return (value.type === 'file' || value.type === 'dir') &&
        (value.content === undefined || typeof value.content === 'string');
    case 'update':
      return typeof value.content === 'string';
    case 'rename':
      return typeof value.newPath === 'string';
    default:
      return true;
  }
}

// Creates a commit from a list of file changes. The committer is always the
// signed-in user; they need write access to the repository. With `baseCommitId`, the
// commit the changes were made on, the answer is 409 if someone has committed since.
// createCommit checks the size limits, the paths and that the text can be stored.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ username: string; repo: string }> }
) {
  const { username, repo } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { message, changes, baseCommitId } = (body ?? {}) as Record<string, unknown>;
  if (
    typeof message !== 'string' ||
    !Array.isArray(changes) ||
    !changes.every(isRepoChange) ||
    (baseCommitId !== undefined && !(typeof baseCommitId === 'string' && UUID.test(baseCommitId)))
  ) {
    return NextResponse.json(
      { error: 'Expected { message: string, changes: RepoChange[], baseCommitId?: string }' },
      { status: 400 }
    );
  }

  try {
    const supabase = await createClient();
    const access = await getRepoAccess(supabase, username, repo);
    if (!access.userId) {
      return NextResponse.json({ error: 'You must be signed in' }, { status: 401 });
    }
    if (!access.permissions.write) {
      return NextResponse.json({ error: 'You do not have write access to this repository' }, { status: 403 });
    }

    const commitId = await createCommit(supabase, {
      projectId: access.projectId,
      message,
      changes,
      baseCommitId,
    });
    return NextResponse.json({ commitId });
  } catch (error) {
    // Errors from 500 up are unexpected: log the details, don't send them.
    if (error instanceof RepoError && error.status < 500) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Failed to create commit', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
