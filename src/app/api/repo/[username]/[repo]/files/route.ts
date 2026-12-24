// app/api/repo/[username]/[repo]/files/route.ts
import { NextResponse } from 'next/server';
import { isUuid, openRepo } from '@/server/access';
import { listFiles } from '@/server/projects';
import { getFileAtCommit, normalizePath, RepoError } from '@/utils/supabase/repo-files';

// Contents differ per visitor and per commit, so nothing in between may store them.
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// ?path=&commit= returns one file with its content; without path, the list of files
// without contents. `commit` defaults to the latest one. Open to signed-out visitors
// of public repositories; a private repository answers 404 to anyone else.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ username: string; repo: string }> }
) {
  try {
    const { username, repo } = await params;
    const query = new URL(req.url).searchParams;
    const path = query.get('path');
    const commit = query.get('commit') || undefined;
    if (path !== null && (!normalizePath(path) || path.includes('\0'))) {
      return json({ error: 'Invalid path' }, 400);
    }

    const opened = await openRepo(username, repo);
    if (commit && !isUuid(commit)) return json({ error: 'Commit not found' }, 404);
    if (path === null) return json({ files: await listFiles(opened, commit) });

    const file = await getFileAtCommit(opened.supabase, opened.access.projectId, path, commit);
    return file ? json({ file }) : json({ error: 'File not found' }, 404);
  } catch (error) {
    // Other statuses carry a raw database message.
    if (error instanceof RepoError && error.status < 500) {
      return json({ error: error.message }, error.status);
    }
    console.error('Failed to read files', error);
    return json({ error: 'Internal server error' }, 500);
  }
}
