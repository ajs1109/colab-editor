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

/** A project as shown in lists. */
export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  is_public: boolean;
  closed: boolean;
  created_at: string;
  /** The last commit or change of the settings. */
  active_at: string;
  /** The name is null for an account without a username; its projects have no address. */
  owner: { id: string; name: string | null };
}

export interface MyProject extends ProjectSummary {
  role: 'owner' | 'admin' | 'write' | 'read';
}

const SUMMARY_COLUMNS =
  'id, name, description, created_by, created_at, updated_at, closed, is_public, head:head_commit_id (committed_at)';

function toSummary(row: any, owner: ProjectSummary['owner']): ProjectSummary {
  const dates = [row.created_at, row.updated_at, row.head?.committed_at].filter(Boolean);
  return {
    id: row.id,
    name: row.name ?? '',
    description: row.description ?? '',
    is_public: !!row.is_public,
    closed: !!row.closed,
    created_at: row.created_at,
    active_at: dates.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a), row.created_at),
    owner,
  };
}

const byActivity = (a: ProjectSummary, b: ProjectSummary) =>
  Date.parse(b.active_at) - Date.parse(a.active_at) || a.name.localeCompare(b.name);

/** The projects the signed-in user owns or is a member of, most recently active first. */
export async function getMyProjects(): Promise<MyProject[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const [owned, memberships] = await Promise.all([
    supabase.from('projects').select(SUMMARY_COLUMNS).eq('created_by', user.id),
    supabase
      .from('project_members')
      .select(`role, project:projects (${SUMMARY_COLUMNS})`)
      .eq('user_id', user.id)
      .eq('invitationStatus', 'accepted'),
  ]);
  if (owned.error) throw owned.error;
  if (memberships.error) throw memberships.error;

  const shared = (memberships.data as unknown as { role: MyProject['role']; project: any }[])
    // Owners have a membership row too.
    .filter(({ project }) => project && project.created_by !== user.id);

  const ownerIds = [user.id, ...shared.map(({ project }) => project.created_by as string)];
  const owners = await supabase
    .from('users')
    .select('id, name')
    .in('id', Array.from(new Set(ownerIds)));
  if (owners.error) throw owners.error;
  const names = new Map((owners.data ?? []).map(({ id, name }) => [id, name as string | null]));
  const owner = (id: string) => ({ id, name: names.get(id) ?? null });

  return [
    ...(owned.data ?? []).map((row) => ({ ...toSummary(row, owner(user.id)), role: 'owner' as const })),
    ...shared.map(({ role, project }) => ({ ...toSummary(project, owner(project.created_by)), role })),
  ].sort(byActivity);
}

/**
 * The projects of a user that the visitor may read, most recently active first. Row-level
 * security leaves the others out.
 */
export async function getProjectsOf(owner: { id: string; name: string }): Promise<ProjectSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('projects')
    .select(SUMMARY_COLUMNS)
    .eq('created_by', owner.id);
  if (error) throw error;
  return (data ?? []).map((row) => toSummary(row, { id: owner.id, name: owner.name })).sort(byActivity);
}
