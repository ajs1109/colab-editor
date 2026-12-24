// app/api/repo/[username]/[repo]/zip/route.ts
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { isUuid, type OpenRepo, openRepo } from '@/server/access';
import { failure } from '@/server/api';
import { getCommitSummary } from '@/server/commits';
import { getProject, listFiles } from '@/server/projects';
import { getBlobContents, RepoError } from '@/utils/supabase/repo-files';
import { archiveName, archiveStream, contentDisposition, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES } from './archive';

// Seconds, the most that every hosting plan allows. The limits in archive.ts follow from it.
export const maxDuration = 60;

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * A client for the time of the download, with the visitor's present access token. The usual
 * one may renew the session on the way, and after the headers are sent the new cookies can't
 * reach the browser any more: it would be signed out. The middleware has just made sure that
 * the token is valid for longer than this may take.
 */
async function downloadClient({ supabase }: OpenRepo) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? null;
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    accessToken: async () => token,
  });
}

// ?commit= is the version to download, the latest one by default. With ?check=1 it only says
// whether that would work, so that a page can show the reason if not. Who can read the
// repository can download it; for anyone else it doesn't exist.
export async function GET(req: Request, { params }: { params: Promise<{ username: string; repo: string }> }) {
  try {
    const { username, repo } = await params;
    const query = new URL(req.url).searchParams;
    const opened = await openRepo(username, repo);
    const commitId = query.get('commit') || (await getProject(opened)).repository.head_commit_id;
    if (!commitId) throw new RepoError('This repository has no files yet', 404);
    if (!isUuid(commitId)) throw new RepoError('Commit not found', 404);

    const [commit, files] = await Promise.all([getCommitSummary(opened, commitId), listFiles(opened, commitId)]);
    const bytes = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
    if (bytes > MAX_ARCHIVE_BYTES) {
      const [size, limit] = [bytes, MAX_ARCHIVE_BYTES].map((n) => Math.ceil(n / 1024 / 1024));
      throw new RepoError(`This version has ${size} MB of files. At most ${limit} MB can be downloaded as a zip.`, 413);
    }
    if (files.length > MAX_ARCHIVE_ENTRIES) {
      const [count, limit] = [files.length, MAX_ARCHIVE_ENTRIES].map((n) => n.toLocaleString('en-US'));
      throw new RepoError(`This version has ${count} files and folders. At most ${limit} can be downloaded as a zip.`, 413);
    }
    if (query.has('check')) return NextResponse.json({ ok: true }, { headers: NO_STORE });

    const client = await downloadClient(opened);
    const name = archiveName(opened.access.name, commit.id);
    const stream = archiveStream(files, name, new Date(commit.committed_at), (shas) =>
      getBlobContents(client, opened.access.projectId, shas)
    );
    return new Response(stream, {
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition(`${name}.zip`),
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return failure('download a repository', error);
  }
}
