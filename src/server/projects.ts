// Reads of projects and their files. See access.ts for how repositories are opened.
import 'server-only';

import type { File as RepoFile } from '@/types/project';
import { createClient } from '@/utils/supabase/server';
import { getFilesAtCommit, RepoError, type RepoPermissions } from '@/utils/supabase/repo-files';
import type { OpenRepo } from './access';

export interface UserCard {
  id: string;
  name: string;
  avatar: string | null;
}

export interface RepositoryDetails {
  id: string;
  name: string;
  description: string;
  is_public: boolean;
  closed: boolean;
  created_by: string;
  created_at: string;
  updated_at: string | null;
  head_commit_id: string | null;
  creator: UserCard;
  members: (UserCard & { role: string })[];
}

/** What the repository header needs: the project, its owner and its members. */
export async function getProject({
  supabase,
  access,
}: OpenRepo): Promise<{ repository: RepositoryDetails; permissions: RepoPermissions }> {
  const [project, creator, members] = await Promise.all([
    supabase
      .from('projects')
      .select('id, name, description, is_public, closed, created_by, created_at, updated_at, head_commit_id')
      .eq('id', access.projectId)
      .maybeSingle(),
    supabase.from('users').select('id, name, avatar').eq('id', access.ownerId).maybeSingle(),
    supabase
      .from('project_members')
      .select('role, user:users (id, name, avatar)')
      .eq('project_id', access.projectId)
      .eq('invitationStatus', 'accepted'),
  ]);
  const error = project.error || creator.error || members.error;
  if (error) throw new RepoError(error.message, 500);
  // Deleted or made private since access was checked.
  if (!project.data || !creator.data) throw new RepoError('Repository not found', 404);

  return {
    repository: {
      ...project.data,
      description: project.data.description ?? '',
      is_public: !!project.data.is_public,
      closed: !!project.data.closed,
      creator: creator.data,
      members: (members.data ?? []).flatMap(({ role, user }) => {
        const card = user as unknown as UserCard | null;
        return card ? [{ ...card, name: card.name ?? 'Unknown', role }] : [];
      }),
    },
    permissions: access.permissions,
  };
}

/** The files and folders at `commitId` (default: latest commit), without contents. */
export async function listFiles(
  { supabase, access }: OpenRepo,
  commitId?: string
): Promise<RepoFile[]> {
  const files = await getFilesAtCommit(supabase, access.projectId, commitId);
  return files.map(({ content: _content, ...file }) => file);
}

const PROJECT_COLUMNS = 'id, name, description, created_by, created_at, updated_at, closed, is_public';

/** The projects the signed-in user owns, then those they are a member of. */
export async function getMyProjects(): Promise<IProject[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const [owned, shared] = await Promise.all([
    supabase
      .from('projects')
      .select(PROJECT_COLUMNS)
      .eq('created_by', user.id)
      .order('created_at', { ascending: false }),
    supabase
      .from('project_members')
      .select(`project:projects (${PROJECT_COLUMNS})`)
      .eq('user_id', user.id)
      .eq('invitationStatus', 'accepted')
      .order('created_at', { ascending: false }),
  ]);
  if (owned.error) throw owned.error;
  if (shared.error) throw shared.error;

  const sharedProjects = (shared.data as unknown as { project: IProject | null }[])
    .map(({ project }) => project)
    // Owners have a membership row too.
    .filter((project): project is IProject => !!project && project.created_by !== user.id);

  return [...(owned.data as unknown as IProject[]), ...sharedProjects].map((project) => ({
    ...project,
    description: project.description ?? '',
  }));
}
