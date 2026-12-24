// Connects the open files of one repository to Supabase and to the app's API.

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
} from '@/lib/collab';
import { commitChanges } from '@/lib/repo-client';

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

/**
 * Files whose last edits are still on their way to the store. Opening one of them has to wait,
 * or it would load without those edits. Outlives the connection on purpose: leaving the page
 * and coming back makes a new one.
 */
const closing = new Map<string, Promise<unknown>>();

/** One per repository page. Any number of files can be open, but each path only once. */
export class RepoConnection {
  private readonly watcher: RepoWatcher;
  private room!: Membership;
  private readonly token: AccessToken;
  private readonly sessions = new Set<FileSession>();

  constructor(readonly repo: EditRepo) {
    this.token = watchAccessToken(supabase);
    this.watcher = new RepoWatcher({
      join: (handlers) => (this.room = joinRepository(supabase, repo.projectId, handlers)),
      loadHead: () => loadRepoHead(supabase, repo.projectId),
    });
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
    const stored = session.destroy();
    if (!this.sessions.delete(session)) return stored;
    this.announce();
    const key = this.key(session.path);
    const entry: Promise<unknown> = Promise.all([closing.get(key), stored]).finally(() => {
      if (closing.get(key) === entry) closing.delete(key);
    });
    closing.set(key, entry);
    return stored;
  }

  /** The latest committed version, or null if there is no such file (any more). */
  async loadFile(path: string): Promise<LoadedFile | null> {
    const { username, name } = this.repo;
    const response = await fetch(
      `/api/repo/${encodeURIComponent(username)}/${encodeURIComponent(name)}/files?${new URLSearchParams({ path })}`,
      { cache: 'no-store' }
    );
    const body = await response.json().catch(() => null);
    if (response.ok) {
      const { content, blob_sha: blobSha, commit_id: commitId } = body.file;
      return { path, content: content ?? '', blobSha: blobSha ?? null, commitId };
    }
    // The other 404s are about the repository, which doesn't mean that the file is gone.
    if (response.status === 404 && body?.error === 'File not found') return null;
    const reason = response.status === 404 ? 'The repository was renamed, deleted or made private' : body?.error;
    throw new Error(reason || 'Could not load the file');
  }

  close() {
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
