// Sets up data through the local stack, for tests that aren't about creating it.
import { randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.LOCAL_STACK_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

export interface Account {
  email: string;
  password: string;
  username: string;
  /** Acts as this person, outside the browser. */
  api: SupabaseClient;
}

const newClient = (key: string) =>
  createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

/** A name nobody has used yet, for example "ada-3f9c21". */
export const unique = (prefix: string) => `${prefix}-${randomBytes(3).toString('hex')}`;

/** An account with a confirmed email and a username. */
export async function createAccount(prefix = 'user'): Promise<Account> {
  const username = unique(prefix);
  const email = `${username}@example.test`;
  const password = 'correct horse';
  const { error } = await newClient(serviceKey).auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;

  const api = newClient(anonKey);
  const signIn = await api.auth.signInWithPassword({ email, password });
  if (signIn.error) throw signIn.error;
  const named = await api.from('users').update({ name: username }).eq('id', signIn.data.user.id).select('id').single();
  if (named.error) throw named.error;
  return { email, password, username, api };
}

export interface Repo {
  id: string;
  name: string;
  /** Path of its page in the app. */
  path: string;
}

/** A repository with a README and, in a second commit "Add files", the given files. */
export async function createRepo(
  owner: Account,
  { isPublic = false, readme = '# Hello\n', files = {} as Record<string, string> } = {}
): Promise<Repo> {
  const name = unique('repo');
  const { data: id, error } = await owner.api.rpc('create_project', {
    p_name: name, p_description: 'Made by a test', p_is_public: isPublic, p_readme: readme,
  });
  if (error) throw error;
  if (Object.keys(files).length) await commit(owner, id, 'Add files', files, 'added');
  return { id, name, path: `/${owner.username}/${name}` };
}

/** Changes a file without the app. `force`: also if that throws away live edits. */
export const commitFile = (by: Account, repo: Repo, path: string, content: string, { force = false } = {}) =>
  commit(by, repo.id, `Change ${path}`, { [path]: content }, 'modified', force);

/** Deletes a file without the app, along with any live edits. */
export async function deleteFile(by: Account, repo: Repo, path: string) {
  await createCommit(by, repo.id, {
    p_message: `Delete ${path}`,
    p_tree: [{ path, name: path.split('/').pop(), type: 'file', is_deleted: true }],
    p_changes: [{ path, change_type: 'deleted', old_path: path, additions: 0, deletions: 1 }],
    p_force: true,
  });
}

export async function addMember(owner: Account, repo: Repo, member: Account, role: 'read' | 'write' | 'admin') {
  const invited = await owner.api.rpc('invite_member', {
    p_project_id: repo.id, p_username: member.username, p_email: null, p_role: role,
  });
  if (invited.error) throw invited.error;
  const accepted = await member.api.rpc('respond_to_invite', { p_project_id: repo.id, p_accept: true });
  if (accepted.error) throw accepted.error;
}

export async function setClosed(owner: Account, repo: Repo, closed: boolean) {
  const { error } = await owner.api.from('projects').update({ closed }).eq('id', repo.id);
  if (error) throw error;
}

/** Names of those with uncommitted live edits in a file. */
export async function draftEditors(as: Account, repo: Repo, path: string): Promise<string[]> {
  const { data, error } = await as.api.rpc('collab_drafts', { p_project_id: repo.id });
  if (error) throw error;
  const draft = (data as { path: string; editors: { name: string }[] }[]).find((entry) => entry.path === path);
  return (draft?.editors ?? []).map(({ name }) => name).sort();
}

/** Controls the imitated Realtime service, see scripts/local-stack/README.md. */
export async function realtime(action: 'faults' | 'disconnect', body: Record<string, unknown>) {
  const response = await fetch(`${url}/local/realtime/${action}`, {
    method: 'POST',
    headers: { 'x-local-stack': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Realtime ${action}: ${response.status}`);
}

async function commit(
  by: Account, projectId: string, message: string, files: Record<string, string>, kind: 'added' | 'modified',
  force = false
) {
  await createCommit(by, projectId, {
    p_message: message,
    p_tree: Object.entries(files).map(([path, content]) => ({ path, name: path.split('/').pop(), type: 'file', content })),
    p_changes: Object.keys(files).map((path) => ({
      path, change_type: kind, old_path: kind === 'modified' ? path : null, new_path: path, additions: 1, deletions: 0,
    })),
    p_force: force,
  });
}

async function createCommit(by: Account, projectId: string, args: Record<string, unknown>) {
  const project = await by.api.from('projects').select('head_commit_id').eq('id', projectId).single();
  if (project.error) throw project.error;
  const { error } = await by.api.rpc('create_commit', {
    p_project_id: projectId,
    p_parent_commit_id: project.data.head_commit_id,
    ...args,
  });
  if (error) throw error;
}

/** What the latest commit has in `path`. */
export async function readFile(as: Account, repo: Repo, path: string): Promise<string | undefined> {
  const { data, error } = await as.api.rpc('file_at_commit', { p_project_id: repo.id, p_path: path });
  if (error) throw error;
  return data[0]?.content;
}

interface Mail {
  id: number;
  subject: string;
  body: string;
  links: string[];
}

/** The newest email to `address`, waiting for it to arrive. `after`: only later than that one. */
export async function receiveMail(address: string, after?: Mail): Promise<Mail> {
  const query = new URLSearchParams({ to: address, wait: '10000', after: String(after?.id ?? 0) });
  const response = await fetch(`${url}/local/mail?${query}`, { headers: { 'x-local-stack': '1' } });
  if (!response.ok) throw new Error(`No email arrived for ${address}`);
  return response.json();
}
