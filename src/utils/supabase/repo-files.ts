// Server-only helpers for the versioned file tree.
//
// Every commit stores a file_tree row only for the paths it touched. The state of
// a project at a commit is the newest row for each path at or before that commit;
// rows with is_deleted = true are tombstones. Contents live in blobs, keyed by hash.
// All writes and tree reads go through the functions in supabase/migrations/0004_rpcs.sql
// and 0007_collab.sql.
//
// Deliberately NOT a "use server" module: these functions must not be callable as
// server actions from the browser. Call them from route handlers and server components.

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { File as RepoFile } from '@/types/project';

export type RepoPermissions = { read: boolean; write: boolean; admin: boolean };

export interface RepoAccess {
  projectId: string;
  /** As stored. The one in the address may differ in upper and lower case. */
  name: string;
  ownerId: string;
  userId: string | null;
  permissions: RepoPermissions;
}

export type RepoChange =
  | { action: 'create'; path: string; type: 'file' | 'dir'; content?: string }
  | { action: 'update'; path: string; content: string }
  | { action: 'delete'; path: string }
  | { action: 'rename'; path: string; newPath: string };

/** A live draft whose text up to log entry `seq` is what the commit contains. */
export interface CommittedDraft {
  path: string;
  generation: number;
  seq: number;
}

/**
 * Why a commit was refused with status 409. Other conflicts, such as creating a file that
 * already exists, have no code.
 * - `stale_parent`: someone else committed since `baseCommitId`
 * - `live_edits`: `paths` have live edits that this commit would throw away
 * - `stale_generation`: the listed live drafts of `paths` have ended
 */
export type CommitConflict = 'stale_parent' | 'live_edits' | 'stale_generation';

export class RepoError extends Error {
  readonly code?: CommitConflict;
  readonly paths?: string[];

  constructor(
    message: string,
    public status: number,
    { code, paths, ...options }: ErrorOptions & { code?: CommitConflict; paths?: string[] } = {}
  ) {
    super(message, options);
    this.code = code;
    this.paths = paths;
  }
}

// Errors our database functions raise on purpose have code PTxyz, where xyz is the HTTP
// status, and a message meant for the user. Anything else may contain database details, so
// it is only kept as the cause.
function databaseError(error: { code?: string; message: string }): RepoError {
  const status = /^PT(\d{3})$/.exec(error.code ?? '')?.[1];
  return status
    ? new RepoError(error.message, Number(status))
    : new RepoError('Internal server error', 500, { cause: error });
}

// The conflicts that create_commit reports, by its message. Its detail has the paths as JSON.
function commitError(error: { code?: string; message: string; details?: string | null }): RepoError {
  if (error.code !== 'PT409') return databaseError(error);
  const paths = parsePaths(error.details);
  switch (error.message) {
    case 'file has unsaved live edits':
      return new RepoError('Someone has live edits in these files that are not in this commit.', 409, {
        code: 'live_edits',
        paths,
      });
    case 'stale generation':
      return new RepoError('The live draft was reset by another commit. Reload and try again.', 409, {
        code: 'stale_generation',
        paths,
      });
    default:
      return new RepoError('The repository has changed since you loaded it. Reload and try again.', 409, {
        code: 'stale_parent',
      });
  }
}

function parsePaths(details: string | null | undefined): string[] {
  try {
    const paths = JSON.parse(details ?? '');
    return Array.isArray(paths) ? paths.map(String) : [];
  } catch {
    return [];
  }
}

const PAGE_SIZE = 1000;

// Mirrors of the limits in create_commit, for errors before anything is sent.
export const MAX_FILE_BYTES = 1_048_576;
export const MAX_COMMIT_BYTES = 4_194_304;
export const MAX_COMMIT_ROWS = 500;
export const MAX_MESSAGE_BYTES = 65_536;
const MAX_PATH_BYTES = 1024;
const MAX_SEGMENT_BYTES = 255;
const MAX_SEGMENTS = 50;

const byteLength = (text: string) => Buffer.byteLength(text, 'utf8');
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const EMPTY_SHA = sha256('');

export function normalizePath(path: string): string {
  return path
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part && part !== '.')
    .join('/');
}

// Normalises a path and rejects what create_commit would reject.
function checkedPath(input: string): string {
  const path = normalizePath(input);
  if (
    !path ||
    /[\u0000-\u001f\u007f-\u009f\\]/.test(path) ||
    !isStorable(path) ||
    byteLength(path) > MAX_PATH_BYTES ||
    path.split('/').length > MAX_SEGMENTS ||
    path.split('/').some((part) => part === '..' || byteLength(part) > MAX_SEGMENT_BYTES)
  ) {
    throw new RepoError(`Invalid path "${input.slice(0, 200)}"`, 422);
  }
  return path;
}

// Postgres can store neither U+0000 nor half of a surrogate pair.
function isStorable(text: string): boolean {
  return !/[\0\p{Surrogate}]/u.test(text);
}

function baseName(path: string) {
  return path.split('/').pop() || path;
}

function parentPath(path: string) {
  return path.split('/').slice(0, -1).join('/');
}

// Count changed lines as a multiset difference. Cheaper than a full diff and
// accurate enough for the +/- summary shown in the commit history.
export function countLineChanges(oldContent: string, newContent: string) {
  // With their line breaks: a break at the end of the file doesn't start another line.
  const oldLines = oldContent.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const newLines = newContent.match(/[^\n]*\n|[^\n]+/g) ?? [];
  const remaining = new Map<string, number>();
  for (const line of oldLines) remaining.set(line, (remaining.get(line) || 0) + 1);

  let additions = 0;
  for (const line of newLines) {
    const count = remaining.get(line) || 0;
    if (count > 0) remaining.set(line, count - 1);
    else additions++;
  }
  let deletions = 0;
  remaining.forEach((count) => (deletions += count));
  return { additions, deletions };
}

export async function getRepoAccess(
  supabase: SupabaseClient,
  username: string,
  repo: string
): Promise<RepoAccess> {
  const { data: owner, error: ownerError } = await supabase
    .from('users')
    .select('id')
    .eq('name', username.toLowerCase())
    .maybeSingle();
  if (ownerError) throw databaseError(ownerError);
  if (!owner) throw new RepoError('User not found', 404);

  // Names are unique regardless of case. PostgREST has no way to escape "*", hence the second check.
  const { data: candidates, error: projectError } = await supabase
    .from('projects')
    .select('id, name, created_by, is_public')
    .eq('created_by', owner.id)
    .ilike('name', repo.replace(/[\\%_]/g, '\\$&'));
  if (projectError) throw databaseError(projectError);
  const project = candidates.find(({ name }) => name.toLowerCase() === repo.toLowerCase());
  if (!project) throw new RepoError('Repository not found', 404);

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let permissions: RepoPermissions = { read: !!project.is_public, write: false, admin: false };

  if (user) {
    if (project.created_by === user.id) {
      permissions = { read: true, write: true, admin: true };
    } else {
      const { data: membership, error: membershipError } = await supabase
        .from('project_members')
        .select('role')
        .eq('project_id', project.id)
        .eq('user_id', user.id)
        .eq('invitationStatus', 'accepted')
        .maybeSingle();
      if (membershipError) throw databaseError(membershipError);
      if (membership) {
        permissions = {
          read: true,
          write: ['write', 'admin'].includes(membership.role),
          admin: membership.role === 'admin',
        };
      }
    }
  }

  return { projectId: project.id, name: project.name, ownerId: project.created_by, userId: user?.id ?? null, permissions };
}

async function getHeadCommitId(supabase: SupabaseClient, projectId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('projects')
    .select('head_commit_id')
    .eq('id', projectId)
    .maybeSingle();
  if (error) throw databaseError(error);
  if (!data) throw new RepoError('Repository not found', 404);
  return data.head_commit_id;
}

async function listFiles(supabase: SupabaseClient, projectId: string, commitId: string): Promise<RepoFile[]> {
  const files: RepoFile[] = [];
  // PostgREST silently cuts a response off at its row limit, so ask for the total and
  // continue until all rows are here. The fixed commit id keeps the pages consistent.
  for (;;) {
    const { data, error, count } = await supabase
      .rpc('files_at_commit', { p_project_id: projectId, p_commit_id: commitId }, { count: 'exact' })
      .order('path')
      .range(files.length, files.length + PAGE_SIZE - 1);
    if (error) throw databaseError(error);
    for (const file of data) files.push({ ...file, is_directory: file.type === 'dir' });
    if (files.length >= (count ?? 0)) break;
    if (!data.length) throw new RepoError('Internal server error', 500, { cause: 'incomplete file list' });
  }
  return files;
}

/**
 * Returns the files and folders of a project as of `commitId` (default: latest commit),
 * without their contents. See getFileAtCommit and getBlobContents for those.
 */
export async function getFilesAtCommit(
  supabase: SupabaseClient,
  projectId: string,
  commitId?: string
): Promise<RepoFile[]> {
  const commit = commitId ?? (await getHeadCommitId(supabase, projectId));
  if (!commit) return [];
  const files = await listFiles(supabase, projectId, commit);
  return files.sort((a, b) =>
    a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1
  );
}

export async function getFileAtLatestCommit(
  supabase: SupabaseClient,
  projectId: string,
  path: string
): Promise<RepoFile | null> {
  return getFileAtCommit(supabase, projectId, path);
}

/** Returns one file with its content as of `commitId` (default: latest commit), or null. */
export async function getFileAtCommit(
  supabase: SupabaseClient,
  projectId: string,
  path: string,
  commitId?: string
): Promise<RepoFile | null> {
  const { data, error } = await supabase.rpc('file_at_commit', {
    p_project_id: projectId,
    p_path: normalizePath(path),
    p_commit_id: commitId ?? null,
  });
  if (error) throw databaseError(error);
  const file = data?.[0];
  if (!file || file.type !== 'file') return null;
  return { ...file, content: file.content ?? '', is_directory: false };
}

/** Loads file contents by hash. Hashes that don't exist (or aren't readable) are left out. */
export async function getBlobContents(
  supabase: SupabaseClient,
  projectId: string,
  shas: (string | null | undefined)[]
): Promise<Map<string, string>> {
  const wanted = Array.from(new Set(shas.filter((sha): sha is string => !!sha)));
  const contents = new Map<string, string>();
  // Small chunks keep the request URL short: each hash is 64 characters.
  for (let i = 0; i < wanted.length; i += 50) {
    const { data, error } = await supabase
      .from('blobs')
      .select('sha256, content')
      .eq('project_id', projectId)
      .in('sha256', wanted.slice(i, i + 50));
    if (error) throw databaseError(error);
    for (const blob of data || []) contents.set(blob.sha256, blob.content);
  }
  return contents;
}

// A file or folder while a commit is being put together. `content` is set only for new
// text; otherwise the file still has the blob it had in the parent commit.
type Entry = {
  type: 'file' | 'dir';
  content?: string;
  blobSha: string | null;
  /** Where the entry was in the parent commit; null if it is new. */
  origin: string | null;
};

type Change = {
  path: string;
  change_type: 'added' | 'modified' | 'deleted' | 'renamed';
  old_path: string | null;
  new_path: string | null;
  oldSha: string | null;
  entry: Entry | null;
};

// Old files can lack a blob, which reads as empty.
const shaOf = (entry: Entry) =>
  entry.content !== undefined ? sha256(entry.content) : entry.blobSha ?? EMPTY_SHA;

function checkInput(message: string, changes: RepoChange[]) {
  if (!changes.length) throw new RepoError('No changes to commit', 400);
  if (changes.length > MAX_COMMIT_ROWS) throw tooManyRows();
  if (!isStorable(message)) throw new RepoError('The commit message contains an unsupported character', 422);
  if (byteLength(message) > MAX_MESSAGE_BYTES) throw new RepoError('The commit message is larger than 64 KB', 413);
  for (const change of changes) {
    const content = 'content' in change ? change.content : undefined;
    if (content === undefined) continue;
    if (!isStorable(content)) {
      throw new RepoError(`"${change.path}" contains an unsupported character; only text files can be saved`, 422);
    }
    if (byteLength(content) > MAX_FILE_BYTES) throw new RepoError(`"${change.path}" is larger than 1 MB`, 413);
  }
}

function tooManyRows() {
  return new RepoError(`A commit can change at most ${MAX_COMMIT_ROWS} files and folders`, 413);
}

/** Applies `changes` in order to `state`, a map of path to entry. */
function applyChanges(state: Map<string, Entry>, changes: RepoChange[]) {
  const newEntry = (type: 'file' | 'dir', content?: string): Entry => ({
    type,
    content,
    blobSha: null,
    origin: null,
  });
  const ensureParents = (path: string) => {
    for (let dir = parentPath(path); dir; dir = parentPath(dir)) {
      const parent = state.get(dir);
      if (parent?.type === 'file') throw new RepoError(`"${dir}" is a file, not a folder`, 409);
      if (parent) break;
      state.set(dir, newEntry('dir'));
    }
  };
  // The path itself and everything below it.
  const subtree = (path: string) =>
    Array.from(state).filter(([p]) => p === path || p.startsWith(`${path}/`));

  for (const change of changes) {
    const path = checkedPath(change.path);
    const entry = state.get(path);

    switch (change.action) {
      case 'create':
        if (entry) throw new RepoError(`"${path}" already exists`, 409);
        ensureParents(path);
        state.set(path, change.type === 'file' ? newEntry('file', change.content ?? '') : newEntry('dir'));
        break;
      case 'update':
        if (entry?.type !== 'file') throw new RepoError(`File "${path}" not found`, 404);
        state.set(path, { ...entry, content: change.content });
        break;
      case 'delete':
        if (!entry) throw new RepoError(`"${path}" not found`, 404);
        for (const [target] of subtree(path)) state.delete(target);
        break;
      case 'rename': {
        const newPath = checkedPath(change.newPath);
        if (!entry) throw new RepoError(`"${path}" not found`, 404);
        if (newPath === path) break;
        if (state.has(newPath)) throw new RepoError(`"${newPath}" already exists`, 409);
        if (newPath.startsWith(`${path}/`)) throw new RepoError('Cannot move a folder into itself', 400);
        ensureParents(newPath);
        for (const [target, moved] of subtree(path)) {
          state.delete(target);
          // The new path can be too long even if both parts were fine.
          state.set(checkedPath(newPath + target.slice(path.length)), moved);
        }
        break;
      }
    }
  }
}

/** Compares two states and returns what has to be stored to get from one to the other. */
function diffStates(before: Map<string, Entry>, after: Map<string, Entry>) {
  const tree: Record<string, unknown>[] = [];
  const changes: Change[] = [];
  const renamedFrom = new Set<string>();

  after.forEach((entry, path) => {
    const old = before.get(path);
    if (old?.type === entry.type && (entry.type === 'dir' || shaOf(old) === shaOf(entry))) return;

    const row = { path, name: baseName(path), type: entry.type };
    if (entry.type === 'dir') {
      tree.push(row);
      return;
    }
    const keepsBlob = entry.content === undefined && entry.blobSha !== null;
    tree.push({
      ...row,
      mime_type: 'text/plain',
      ...(keepsBlob ? { blob_sha: entry.blobSha } : { content: entry.content ?? '' }),
    });

    if (old?.type === 'file') {
      changes.push({ path, change_type: 'modified', old_path: path, new_path: path, oldSha: old.blobSha, entry });
    } else if (entry.origin) {
      renamedFrom.add(entry.origin);
      const oldSha = before.get(entry.origin)?.blobSha ?? null;
      changes.push({ path, change_type: 'renamed', old_path: entry.origin, new_path: path, oldSha, entry });
    } else {
      changes.push({ path, change_type: 'added', old_path: null, new_path: path, oldSha: null, entry });
    }
  });

  before.forEach((old, path) => {
    const now = after.get(path);
    if (!now) tree.push({ path, name: baseName(path), type: old.type, is_deleted: true });
    if (old.type === 'file' && now?.type !== 'file' && !renamedFrom.has(path)) {
      changes.push({ path, change_type: 'deleted', old_path: path, new_path: null, oldSha: old.blobSha, entry: null });
    }
  });

  return { tree, changes };
}

/** Adds the line counts, loading only the contents that are needed for them. */
async function countChanges(supabase: SupabaseClient, projectId: string, changes: Change[]) {
  const isPureMove = ({ oldSha, entry }: Change) => !!entry && shaOf(entry) === (oldSha ?? EMPTY_SHA);
  const needed = changes.filter((change) => !isPureMove(change));
  const contents = await getBlobContents(
    supabase,
    projectId,
    needed.flatMap(({ oldSha, entry }) => [oldSha, entry?.content === undefined ? entry?.blobSha : null])
  );
  const textOf = (sha: string | null | undefined) => (sha && contents.get(sha)) || '';

  return changes.map((change) => {
    const { oldSha, entry, ...row } = change;
    if (isPureMove(change)) return { ...row, additions: 0, deletions: 0 };
    return { ...row, ...countLineChanges(textOf(oldSha), entry?.content ?? textOf(entry?.blobSha)) };
  });
}

/**
 * Applies `changes` on top of `baseCommitId` (default: the latest commit) and records them
 * as a new commit by the signed-in user. Returns the new commit id. Fails with status 409
 * if the base is no longer the latest commit, also when that happens while this runs.
 *
 * `docs` lists the live drafts that this commit saves; they stay open for more editing.
 * Drafts of other changed files end. If that would throw away live edits, the commit fails
 * with status 409 unless `force` is set.
 */
export async function createCommit(
  supabase: SupabaseClient,
  {
    projectId,
    message,
    changes,
    baseCommitId,
    docs = [],
    force = false,
  }: {
    projectId: string;
    message: string;
    changes: RepoChange[];
    baseCommitId?: string;
    docs?: CommittedDraft[];
    force?: boolean;
  }
): Promise<string> {
  checkInput(message, changes);

  // One fixed parent for both the file list and the new commit.
  const parentId = baseCommitId ?? (await getHeadCommitId(supabase, projectId));
  const files = parentId ? await listFiles(supabase, projectId, parentId) : [];
  const before = new Map<string, Entry>(
    files.map((f) => [f.path, { type: f.type, blobSha: f.blob_sha ?? null, origin: f.path }])
  );
  const after = new Map(before);
  applyChanges(after, changes);

  const { tree, changes: changed } = diffStates(before, after);
  if (!tree.length) throw new RepoError('No changes to commit', 400);
  if (tree.length > MAX_COMMIT_ROWS) throw tooManyRows();
  const newBytes = tree.reduce((sum, row) => sum + byteLength((row.content as string) ?? ''), 0);
  if (newBytes > MAX_COMMIT_BYTES) throw new RepoError('A commit can contain at most 4 MB of new content', 413);

  const { data, error } = await supabase.rpc('create_commit', {
    p_project_id: projectId,
    p_message: message.trim() || 'Update files',
    p_parent_commit_id: parentId,
    p_tree: tree,
    p_changes: await countChanges(supabase, projectId, changed),
    p_docs: docs.length ? docs.map(({ path, generation, seq }) => ({ path: checkedPath(path), generation, seq })) : null,
    p_force: force,
  });
  if (error) throw commitError(error);
  return data;
}
