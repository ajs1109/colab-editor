import { notFound } from 'next/navigation';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import { getFileAtLatestCommit, normalizePath } from '@/utils/supabase/repo-files';
import EditPage from './_components/EditPage';

export default async function FileEditPage({
  params,
}: {
  params: Promise<{ username: string; repo: string; filepath: string[] }>;
}) {
  const { filepath, ...names } = await params;
  const username = decodeParam(names.username);
  const repo = decodeParam(names.repo);
  const path = normalizePath(filepath.map(decodeParam).join('/'));
  const { supabase, access } = await orNotFound(openRepo(username, repo));

  const file = await orNotFound(getFileAtLatestCommit(supabase, access.projectId, path));
  if (!file) notFound();

  // Signed-out visitors of a public repository get the read-only editor.
  const { data: profile } = access.userId
    ? await supabase.from('users').select('name, avatar').eq('id', access.userId).maybeSingle()
    : { data: null };

  return (
    <EditPage
      username={username}
      repo={repo}
      projectId={access.projectId}
      filepath={path}
      file={file.content ?? ''}
      canEdit={access.permissions.write}
      currentUser={{
        id: access.userId ?? 'anonymous',
        name: profile?.name || 'Anonymous',
        avatar: profile?.avatar ?? null,
      }}
    />
  );
}
