// app/api/repo/[username]/[repo]/commits/route.ts
import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import {
  CommittedDraft,
  createCommit,
  getRepoAccess,
  MAX_COMMIT_ROWS,
  normalizePath,
  RepoChange,
  RepoError,
} from '@/utils/supabase/repo-files';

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

function isCommittedDraft(value: any): value is CommittedDraft {
  return !!value && typeof value.path === 'string' &&
    Number.isInteger(value.generation) && value.generation > 0 && value.generation <= 0x7fffffff &&
    Number.isSafeInteger(value.seq) && value.seq >= 0;
}

// `docs` has at most one entry per path.
function isDraftList(value: unknown): value is CommittedDraft[] {
  return Array.isArray(value) && value.length <= MAX_COMMIT_ROWS && value.every(isCommittedDraft) &&
    new Set(value.map((doc) => normalizePath(doc.path))).size === value.length;
}

// Creates a commit from a list of file changes. The committer is always the
// signed-in user; they need write access to the repository. With `baseCommitId`, the
// commit the changes were made on, the answer is 409 if someone has committed since.
// `docs` and `force` say what happens to live drafts of the changed files, see createCommit.
// A 409 that the client can act on has a `code` and, for live drafts, the `paths`.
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

  const { message, changes, baseCommitId, docs, force } = (body ?? {}) as Record<string, unknown>;
  if (
    typeof message !== 'string' ||
    !Array.isArray(changes) ||
    !changes.every(isRepoChange) ||
    (baseCommitId !== undefined && !(typeof baseCommitId === 'string' && UUID.test(baseCommitId))) ||
    (docs !== undefined && !isDraftList(docs)) ||
    (force !== undefined && typeof force !== 'boolean')
  ) {
    return NextResponse.json(
      {
        error:
          'Expected { message: string, changes: RepoChange[], baseCommitId?: string, ' +
          'docs?: { path: string, generation: number, seq: number }[], force?: boolean }',
      },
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
      docs,
      force,
    });
    return NextResponse.json({ commitId });
  } catch (error) {
    // Errors from 500 up are unexpected: log the details, don't send them.
    if (error instanceof RepoError && error.status < 500) {
      const { message: text, code, paths, status } = error;
      return NextResponse.json({ error: text, code, paths }, { status });
    }
    console.error('Failed to create commit', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
