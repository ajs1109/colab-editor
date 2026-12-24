import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import type { File as RepoFile } from '@/types/project';
import { getFileAtLatestCommit, normalizePath } from '@/utils/supabase/repo-files';
import EditPage from '../_components/EditPage';
import { editTitle } from '../_lib/names';

interface PageProps {
  params: Promise<{ username: string; repo: string; filepath: string[] }>;
}

async function readParams(params: PageProps['params']) {
  const { username, repo, filepath } = await params;
  return {
    username: decodeParam(username),
    repo: decodeParam(repo),
    path: normalizePath(filepath.map(decodeParam).join('/')),
  };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { username, repo, path } = await readParams(params);
  // Absolute, because EditPage sets the same title when another file is opened.
  return { title: { absolute: editTitle(path, { username, name: repo }) } };
}

export default async function FileEditPage({ params }: PageProps) {
  const { username, repo, path } = await readParams(params);
  const { supabase, access } = await orNotFound(openRepo(username, repo));

  const [file, project, profile] = await Promise.all([
    // `commit_id` is the latest commit, whether or not it changed this file.
    orNotFound(getFileAtLatestCommit(supabase, access.projectId, path)) as Promise<
      (RepoFile & { commit_id: string }) | null
    >,
    supabase.from('projects').select('closed').eq('id', access.projectId).maybeSingle(),
    access.userId ? supabase.from('users').select('name').eq('id', access.userId).maybeSingle() : null,
  ]);
  if (!file) notFound();

  return (
    <EditPage
      repo={{
        username,
        name: repo,
        projectId: access.projectId,
        canWrite: access.permissions.write,
        closed: !!project.data?.closed,
        user: access.userId ? { id: access.userId, name: profile?.data?.name || 'Someone' } : null,
      }}
      file={{ path, content: file.content ?? '', blobSha: file.blob_sha ?? null, commitId: file.commit_id }}
    />
  );
}
