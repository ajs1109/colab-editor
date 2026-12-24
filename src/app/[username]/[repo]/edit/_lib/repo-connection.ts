// Connects the open files of one repository to Supabase and to the app's API.

import { loadDrafts } from '@/components/repo/activity';
import { type Membership, joinRepository } from '@/components/repo/room';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from '@/lib/apiClient';
import {
  type AccessToken,
  CollabProvider,
  FileSession,
  type FileVersion,
  type Person,
  RepoWatcher,
  SupabaseCollabStore,
  SupabaseTransport,
  loadRepoHead,
  toFileVersion,
  watchAccessToken,
  withCoAuthors,
} from '@/lib/collab';
import { type CommittedDraft, type RepoChange, commitChanges } from '@/lib/repo-client';
import { type CommitStep, FileList } from './file-list';
import { type TreeEntry, isWithin, moved } from './tree';

export interface EditRepo {
  username: string;
  name: string;
  projectId: string;
  canWrite: boolean;
  closed: boolean;
  /** Null when signed out. */
  user: { id: string; name: string } | null;
}

/** A committed file as the server sends it. */
export interface LoadedFile {
  path: string;
  content: string;
  blobSha: string | null;
  commitId: string;
}

export interface LostEdits {
  path: string;
  text: string;
}

/**
 * Files whose last edits are still on their way to the store. Opening one of them has to wait,
 * or it would load without those edits. Outlives the connection on purpose: leaving the page
 * and coming back makes a new one.
 */
const closing = new Map<string, Promise<unknown>>();

/** One per repository page. Any number of files can be open, but each path only once. */
export class RepoConnection {
  /** The files of the latest commit. */
  readonly files: FileList;
  /** Called if the last edits of a file that was closed could not be stored. */
  onLostEdits: ((lost: LostEdits) => void) | null = null;

  private readonly watcher: RepoWatcher;
  private room!: Membership;
  private readonly token: AccessToken;
  private readonly sessions = new Set<FileSession>();

  /** `commitId`: the latest commit as far as the page knows. */
  constructor(
    readonly repo: EditRepo,
    commitId: string
  ) {
    this.token = watchAccessToken(supabase);
    this.watcher = new RepoWatcher({
      join: (handlers) =>
        (this.room = joinRepository(supabase, repo.projectId, {
          ...handlers,
          onEditing: (claims) => this.files.setClaims(claims),
        })),
      loadHead: () => loadRepoHead(supabase, repo.projectId),
    });
    this.files = new FileList({
      commitId,
      feed: this.watcher,
      loadStep: (id) => this.loadStep(id),
      loadEntries: (id) => this.loadEntries(id),
      loadDrafts: () => loadDrafts(supabase, repo.projectId),
    });
  }

  /** Looks for commits that weren't announced. */
  check() {
    this.watcher.check();
  }

  /** Close it with `closeFile`. */
  openFile({ path, content, blobSha, commitId }: LoadedFile): FileSession {
    const { projectId, canWrite, closed, user, username, name } = this.repo;
    const session = new FileSession({
      path,
      canWrite,
      closed,
      userId: user?.id ?? null,
      initial: toFileVersion(content, blobSha, commitId),
      repo: this.watcher,
      after: closing.get(this.key(path)),
      loadFile: async () => {
        const file = await this.loadFile(path);
        return file && toFileVersion(file.content, file.blobSha, file.commitId);
      },
      connect: (base, mayWrite) => this.connect(path, base, mayWrite),
      commit: ({ message, content: text, ...options }) =>
        commitChanges(username, name, message, [{ action: 'update', path, content: text }], options),
      resetDraft: async (generation) => {
        const { error } = await supabase.rpc('collab_reset', { p_project_id: projectId, p_path: path, p_generation: generation });
        // Someone else was faster.
        if (error && error.message !== 'stale generation') throw new Error(error.message);
      },
      loadEditors: async () => {
        const { data, error } = await supabase
          .rpc('collab_drafts', { p_project_id: projectId })
          .eq('path', path)
          .maybeSingle();
        if (error) throw error;
        return (data as { editors: Person[] } | null)?.editors ?? [];
      },
    });
    this.sessions.add(session);
    session.subscribe(() => this.announce());
    this.announce();
    return session;
  }

  /** Stores the last edits. The file can be opened again right away; that waits for them. */
  closeFile(session: FileSession): Promise<boolean> {
    const { live, unsafe, changed, changedBy } = session.getView();
    const text = unsafe && live ? live.text.toString() : null;
    const stored = session.destroy();
    if (!this.sessions.delete(session)) return stored;
    this.announce();
    if (changed) {
      const editors = changedBy.map(({ name, ...person }) => ({ ...person, name: name ?? 'Someone' }));
      this.files.noteDraft({ path: session.path, editors });
    }
    void stored.then((isStored) => {
      if (!isStored && text !== null) this.onLostEdits?.({ path: session.path, text });
      void this.files.loadDrafts();
    });
    const key = this.key(session.path);
    const entry: Promise<unknown> = Promise.all([closing.get(key), stored]).finally(() => {
      if (closing.get(key) === entry) closing.delete(key);
    });
    closing.set(key, entry);
    return stored;
  }

  /** The latest committed version, or null if there is no such file (any more). */
  async loadFile(path: string): Promise<LoadedFile | null> {
    const { response, body } = await this.getFiles({ path });
    if (response.ok) {
      const { content, blob_sha: blobSha, commit_id: commitId } = body.file;
      return { path, content: content ?? '', blobSha: blobSha ?? null, commitId };
    }
    // The other 404s are about the repository, which doesn't mean that the file is gone.
    if (response.status === 404 && body?.error === 'File not found') return null;
    const reason = response.status === 404 ? 'The repository was renamed, deleted or made private' : body?.error;
    throw new Error(reason || 'Could not load the file');
  }

  /** The file that `path` was renamed to, if that is why it no longer exists. */
  async findRenamed(path: string): Promise<LoadedFile | null> {
    let from = path;
    // It may have been renamed several times.
    for (let i = 0; i < 5; i++) {
      const { data, error } = await supabase
        .from('file_changes')
        .select('change_type, new_path, commit:commits!inner(project_id, seq)')
        .eq('commit.project_id', this.repo.projectId)
        .eq('old_path', from)
        .in('change_type', ['renamed', 'deleted'])
        .order('commit(seq)', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (data?.change_type !== 'renamed') return null;
      const file = await this.loadFile(data.new_path);
      if (file) return file;
      from = data.new_path;
    }
    return null;
  }

  /**
   * Renames a file or folder, or deletes it if `newPath` is null, as a commit of its own. The
   * live edits in a renamed file that is open here become part of the commit, because its draft
   * ends. Those in other files make it fail with `live_edits`, unless `force` is set.
   */
  async moveOrDelete(path: string, newPath: string | null, { force = false } = {}): Promise<void> {
    const { username, name, user } = this.repo;
    const { commitId, entries } = this.files.getView();
    let message = newPath === null ? `Delete ${path}` : `Rename ${path} to ${newPath}`;
    const changes: RepoChange[] = [newPath === null ? { action: 'delete', path } : { action: 'rename', path, newPath }];
    // Old folders can exist only through their files. The server wants something to rename.
    if (!entries?.some((entry) => entry.path === path)) changes.unshift({ action: 'create', path, type: 'dir' });
    const docs: CommittedDraft[] = [];
    if (newPath !== null) {
      for (const session of Array.from(this.sessions)) {
        const draft = isWithin(session.path, path) ? await session.takeDraft() : null;
        if (!draft) continue;
        docs.push(draft.doc);
        changes.push({ action: 'update', path: moved(session.path, path, newPath), content: draft.content });
        message = withCoAuthors(message, draft.editors.filter(({ id }) => id !== user?.id));
      }
    }
    const options = { baseCommitId: commitId ?? undefined, docs, force };
    await this.files.follow(await commitChanges(username, name, message, changes, options));
  }

  close() {
    this.files.close();
    this.sessions.forEach((session) => void this.closeFile(session));
    this.watcher.close();
    this.token.dispose();
  }

  /** Tells people looking at the repository which file is being edited here. */
  private announce() {
    const { user } = this.repo;
    const session = Array.from(this.sessions).reverse().find((open) => {
      const { lock, gone } = open.getView();
      return !gone && (lock === null || lock === 'opening');
    });
    this.room.setEditing(user && session ? { userId: user.id, path: session.path } : null);
  }

  private async getFiles(query: Record<string, string>) {
    const { username, name } = this.repo;
    const url = `/api/repo/${encodeURIComponent(username)}/${encodeURIComponent(name)}/files`;
    const response = await fetch(`${url}?${new URLSearchParams(query)}`, { cache: 'no-store' });
    return { response, body: await response.json().catch(() => null) };
  }

  private async loadEntries(commitId: string): Promise<TreeEntry[]> {
    const { response, body } = await this.getFiles({ commit: commitId });
    if (!response.ok) throw new Error(body?.error || 'Could not load the files');
    return (body.files as TreeEntry[]).map(({ path, type }) => ({ path, type }));
  }

  private async loadStep(commitId: string): Promise<CommitStep | null> {
    const { data, error } = await supabase
      .from('commits')
      .select('seq, parent_commit_id, file_tree(path, type, is_deleted)')
      .eq('project_id', this.repo.projectId)
      .eq('id', commitId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (
      data && {
        seq: data.seq,
        parentId: data.parent_commit_id,
        touched: data.file_tree.map(({ path, type, is_deleted }) => ({ path, type, isDeleted: !!is_deleted })),
      }
    );
  }

  private key(path: string) {
    return `${this.repo.projectId}:${path}`;
  }

  private connect(path: string, base: FileVersion, canWrite: boolean) {
    const { projectId, user } = this.repo;
    return new CollabProvider({
      canWrite,
      user: user ?? { id: 'anonymous', name: 'Anonymous' },
      initialText: base.text,
      transport: new SupabaseTransport({ client: supabase, projectId, path, userId: user?.id ?? null }),
      store: new SupabaseCollabStore({
        url: SUPABASE_URL,
        apiKey: SUPABASE_ANON_KEY,
        token: this.token,
        projectId,
        path,
        seedBlobSha: base.blobSha,
      }),
    });
  }
}
