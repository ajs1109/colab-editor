// Tells open files when someone commits.

import type { SupabaseClient } from '@supabase/supabase-js';
import { type Clock, systemClock } from './clock';
import { type RealtimeHost, SupabaseTopic } from './supabase-topic';

export interface CommitNotice {
  commitId: string;
  /** 1, 2, 3… per repository. */
  seq: number;
  committer: { id: string; name: string | null };
  /** Null if there were too many to list. */
  paths: string[] | null;
  /** The generation that each live draft of these paths has now. */
  drafts: { path: string; generation: number }[];
}

/** Null: the repository is gone, or may no longer be read. */
export type RepoHead = { commitId: string | null; closed: boolean } | null;

/** What a file needs to know about its repository. */
export interface RepoFeed {
  onCommit(callback: (notice: CommitNotice) => void): () => void;
  onHead(callback: (head: RepoHead) => void): () => void;
  /** Look at the repository again now. */
  check(): void;
}

export interface RepoWatcherOptions {
  client: RealtimeHost;
  projectId: string;
  loadHead: () => Promise<RepoHead>;
  clock?: Clock;
  page?: EventTarget | null;
}

const CHECK_GAP = 2_000;
/** For networks that block WebSockets, where no announcement ever arrives. */
const CHECK_EVERY = 60_000;

/**
 * Announcements can get lost, so the latest commit is also looked up after every (re)connection,
 * on focus and once a minute. One watcher serves all open files of a repository.
 */
export class RepoWatcher implements RepoFeed {
  private readonly commitListeners = new Set<(notice: CommitNotice) => void>();
  private readonly headListeners = new Set<(head: RepoHead) => void>();
  private readonly topic: SupabaseTopic;
  private readonly clock: Clock;
  private readonly loadHead: () => Promise<RepoHead>;
  private readonly cleanups: (() => void)[] = [];
  private checkTimer: unknown = null;
  private minuteTimer: unknown = null;
  private checkedAt = -Infinity;
  private isClosed = false;

  constructor({ client, projectId, loadHead, clock = systemClock, page }: RepoWatcherOptions) {
    this.clock = clock;
    this.loadHead = loadHead;
    this.topic = new SupabaseTopic({
      client,
      clock,
      topic: `repo:${projectId.toLowerCase()}`,
      listen: (channel) => {
        channel.on('broadcast', { event: 'commit-created' }, ({ payload }: { payload?: unknown }) => {
          const notice = parseCommitNotice(payload);
          if (notice) this.commitListeners.forEach((callback) => callback(notice));
        });
      },
      onStatus: (status) => status === 'connected' && this.check(),
    });

    const target = page !== undefined ? page : typeof window === 'undefined' ? null : window;
    const check = () => this.check();
    ['focus', 'online', 'pageshow'].forEach((event) => {
      target?.addEventListener(event, check);
      this.cleanups.push(() => target?.removeEventListener(event, check));
    });
    this.everyMinute();
  }

  onCommit(callback: (notice: CommitNotice) => void) {
    this.commitListeners.add(callback);
    return () => void this.commitListeners.delete(callback);
  }

  onHead(callback: (head: RepoHead) => void) {
    this.headListeners.add(callback);
    return () => void this.headListeners.delete(callback);
  }

  check() {
    if (this.isClosed || this.checkTimer !== null) return;
    const wait = Math.max(0, this.checkedAt + CHECK_GAP - this.clock.now());
    this.checkTimer = this.clock.setTimeout(() => {
      this.checkTimer = null;
      this.checkedAt = this.clock.now();
      this.loadHead().then(
        (head) => !this.isClosed && this.headListeners.forEach((callback) => callback(head)),
        () => {} // offline: there will be another reason to look
      );
    }, wait);
  }

  close() {
    this.isClosed = true;
    this.clock.clearTimeout(this.checkTimer);
    this.clock.clearTimeout(this.minuteTimer);
    this.cleanups.forEach((cleanup) => cleanup());
    this.topic.close();
  }

  private everyMinute() {
    this.minuteTimer = this.clock.setTimeout(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') this.check();
      this.everyMinute();
    }, CHECK_EVERY);
  }
}

/** Only the database can send on this channel, but a new version of it may send something else. */
export function parseCommitNotice(value: unknown): CommitNotice | null {
  const { commitId, seq, committer, paths, drafts, truncated } = (value ?? {}) as Record<string, any>;
  if (typeof commitId !== 'string' || !Number.isSafeInteger(seq)) return null;
  return {
    commitId,
    seq,
    committer: { id: String(committer?.id ?? ''), name: typeof committer?.name === 'string' ? committer.name : null },
    paths: truncated || !Array.isArray(paths) ? null : paths.map(String),
    drafts: Array.isArray(drafts) ? drafts : [],
  };
}

export async function loadRepoHead(client: Pick<SupabaseClient, 'from'>, projectId: string): Promise<RepoHead> {
  const { data, error } = await client
    .from('projects')
    .select('head_commit_id, closed')
    .eq('id', projectId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data && { commitId: data.head_commit_id, closed: !!data.closed };
}
