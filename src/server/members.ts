// Members and invitations. What each caller may see and do is enforced by the database,
// in supabase/migrations/0008_invites.sql.
import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/server';
import { RepoError } from '@/utils/supabase/repo-files';
import { isUuid, type OpenRepo } from './access';
import type { UserCard } from './projects';

export type MemberRole = 'read' | 'write' | 'admin';
export const isMemberRole = (value: unknown): value is MemberRole =>
  value === 'read' || value === 'write' || value === 'admin';

export interface Member {
  /** project_members.id. Null for an owner without a membership row. */
  id: string | null;
  user: UserCard;
  role: MemberRole | 'owner';
}

/** Someone who was invited and hasn't answered yet. */
export interface PendingInvitation {
  id: string;
  /** Exactly one of these two is set. */
  username: string | null;
  email: string | null;
  role: MemberRole;
  invited_at: string | null;
  invited_by: string | null;
}

/** An invitation as the invited person sees it. */
export interface MyInvitation {
  project_id: string;
  project_name: string;
  owner_name: string | null;
  inviter_name: string | null;
  role: MemberRole;
  invited_at: string | null;
  by_email: boolean;
}

export interface Membership {
  /** project_members.id */
  id: string;
  role: MemberRole;
  project: string;
  owner: string;
}

/** The path of a repository. */
export function repoPath(owner: string, name: string): string {
  return `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function check(error: { message: string } | null): void {
  if (error) throw new RepoError('Internal server error', 500, { cause: error });
}

/** The owner, then everyone who has joined, by name. */
export async function getMembers({ supabase, access }: OpenRepo): Promise<Member[]> {
  const [owner, members] = await Promise.all([
    supabase.from('users').select('id, name, avatar').eq('id', access.ownerId).maybeSingle(),
    supabase
      .from('project_members')
      .select('id, user_id, role, user:users (id, name, avatar)')
      .eq('project_id', access.projectId)
      .eq('invitationStatus', 'accepted'),
  ]);
  check(owner.error ?? members.error);

  const toMember = (id: string | null, user: UserCard | null, role: Member['role']): Member[] =>
    user ? [{ id, user: { ...user, name: user.name ?? 'Unknown' }, role }] : [];
  const rows = (members.data ?? []) as unknown as {
    id: string;
    user_id: string;
    role: MemberRole;
    user: UserCard | null;
  }[];
  return [
    ...toMember(null, owner.data, 'owner'),
    ...rows
      .filter((row) => row.user_id !== access.ownerId)
      .flatMap((row) => toMember(row.id, row.user, row.role))
      .sort((a, b) => a.user.name.localeCompare(b.user.name)),
  ];
}

/** Pending invitations of a repository. Admins only. */
export async function getPendingInvitations({ supabase, access }: OpenRepo): Promise<PendingInvitation[]> {
  const { data, error } = await supabase.rpc('project_invitations', { p_project_id: access.projectId });
  check(error);
  return data ?? [];
}

/** The signed-in user's pending invitations, newest first. */
export async function getMyInvitations(supabase: SupabaseClient): Promise<MyInvitation[]> {
  const { data, error } = await supabase.rpc('my_invitations');
  check(error);
  return data ?? [];
}

/** The path of a project the signed-in user belongs to, or null. */
export async function getJoinedProjectPath(supabase: SupabaseClient, projectId: string): Promise<string | null> {
  const role = await supabase.rpc('project_role', { p_project_id: projectId });
  check(role.error);
  if (!role.data) return null;

  const project = await supabase.from('projects').select('name, created_by').eq('id', projectId).maybeSingle();
  check(project.error);
  if (!project.data) return null;
  const owner = await supabase.from('users').select('name').eq('id', project.data.created_by).maybeSingle();
  check(owner.error);
  return owner.data?.name ? repoPath(owner.data.name, project.data.name) : null;
}

/** Other people's projects that the signed-in user has joined. */
export async function getMyMemberships(): Promise<Membership[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const memberships = await supabase
    .from('project_members')
    .select('id, role, project:projects (name, created_by)')
    .eq('user_id', user.id)
    .eq('invitationStatus', 'accepted')
    .order('created_at', { ascending: false });
  check(memberships.error);
  const rows = (
    (memberships.data ?? []) as unknown as {
      id: string;
      role: MemberRole;
      project: { name: string; created_by: string } | null;
    }[]
  ).flatMap((row) => (row.project && row.project.created_by !== user.id ? [{ ...row, project: row.project }] : []));
  if (!rows.length) return [];

  const owners = await supabase
    .from('users')
    .select('id, name')
    .in('id', Array.from(new Set(rows.map((row) => row.project.created_by))));
  check(owners.error);
  const names = new Map((owners.data ?? []).map((owner) => [owner.id, owner.name]));
  return rows.flatMap(({ id, role, project }) => {
    const owner = names.get(project.created_by);
    return owner ? [{ id, role, project: project.name, owner }] : [];
  });
}

/**
 * The membership or invitation `id` of this repository, as far as the caller can see it:
 * admins see all, others only those who joined, and themselves.
 */
export async function findMembership(
  { supabase, access }: OpenRepo,
  id: string
): Promise<{ id: string; user_id: string | null; role: MemberRole }> {
  const missing = new RepoError('This person is no longer a member or invited', 404);
  if (!isUuid(id)) throw missing;
  const { data, error } = await supabase
    .from('project_members')
    .select('id, user_id, role')
    .eq('id', id)
    .eq('project_id', access.projectId)
    .maybeSingle();
  check(error);
  if (!data) throw missing;
  return data;
}
