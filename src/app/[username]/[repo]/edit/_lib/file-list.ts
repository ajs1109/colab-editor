// The files and folders of the latest commit, kept up to date while the page is open.

import type { Draft } from '@/components/repo/activity';
import type { Editing } from '@/components/repo/room';
import type { RepoFeed } from '@/lib/collab';
import { type Clock, systemClock } from '@/lib/collab/clock';
import type { TreeEntry } from './tree';

/** What one commit did to the list of files. */
export interface CommitStep {
  /** 1, 2, 3… per repository. */
  seq: number;
  parentId: string | null;
  /** Everything that it added, changed or deleted; for a folder also what was in it. */
  touched: (TreeEntry & { isDeleted: boolean })[];
}

export interface FileListView {
  /** Null until loaded. Not sorted. */
  entries: TreeEntry[] | null;
  /** The commit that `entries` belongs to: what a change of them has to be based on. */
  commitId: string | null;
  /** The first attempt to load failed. */
  failed: boolean;
  /** Files with live edits that aren't committed, and who made them. */
  drafts: Draft[];
  /** Who says to be editing what: not to be trusted, see room.ts. */
  claims: Editing[];
  /** Set once the repository has been looked at; it can be closed or reopened at any time. */
  closed: boolean | null;
}

export interface FileListOptions {
  /** Where to start; a newer one is found by itself. */
  commitId: string;
  feed: RepoFeed;
  /** Null if there is no such commit. */
  loadStep(commitId: string): Promise<CommitStep | null>;
  loadEntries(commitId: string): Promise<TreeEntry[]>;
  loadDrafts(): Promise<Draft[]>;
  clock?: Clock;
}

export const EMPTY_LIST: FileListView = { entries: null, commitId: null, failed: false, drafts: [], claims: [], closed: null };

/** Nothing announces new drafts, so they are looked up now and then. */
const DRAFTS_EVERY = 20_000;

/**
 * Most commits change a few files, so only those are loaded, unless a commit was missed: a list
 * of thousands of files is large, and everyone who has the page open needs every update.
 */
export class FileList {
  private readonly clock: Clock;
  private readonly listeners = new Set<() => void>();
  private readonly cleanups: (() => void)[];
  private view = EMPTY_LIST;
  private seq = 0;
  /** Commits that have been heard of and not been looked at. */
  private readonly pending = new Set<string>();
  private updating: Promise<void> | null = null;
  private draftsTimer: unknown = null;
  private draftsRun = 0;
  private isClosed = false;

  constructor(private readonly options: FileListOptions) {
    this.clock = options.clock ?? systemClock;
    this.cleanups = [
      options.feed.onCommit(({ commitId }) => void this.follow(commitId)),
      options.feed.onHead((head) => {
        if (!head) return;
        this.publish({ closed: head.closed });
        if (head.commitId) void this.follow(head.commitId);
        void this.loadDrafts();
      }),
    ];
    void this.follow(options.commitId);
    void this.loadDrafts();
  }

  getView = (): FileListView => this.view;

  subscribe = (callback: () => void): (() => void) => {
    this.listeners.add(callback);
    return () => void this.listeners.delete(callback);
  };

  /** Goes to this commit, unless it is an older one. Resolves when done, also if that failed. */
  async follow(commitId: string): Promise<void> {
    if (commitId === this.view.commitId || this.isClosed) return;
    this.pending.add(commitId);
    this.updating ??= this.update();
    await this.updating;
  }

  retry() {
    this.publish({ failed: false });
    void this.follow(this.options.commitId);
    this.options.feed.check();
  }

  /** Shows a draft that the database will report as soon as it is asked. */
  noteDraft(draft: Draft) {
    const { drafts } = this.view;
    if (!drafts.some(({ path }) => path === draft.path)) this.publish({ drafts: [...drafts, draft] });
  }

  /** Who edits what has changed, and with it probably which files have drafts. */
  setClaims(claims: Editing[]) {
    this.publish({ claims });
    void this.loadDrafts();
  }

  async loadDrafts(): Promise<void> {
    if (this.isClosed) return;
    this.clock.clearTimeout(this.draftsTimer);
    const run = ++this.draftsRun;
    const isVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
    const drafts = isVisible ? await this.options.loadDrafts().catch(() => null) : null;
    if (this.isClosed || run !== this.draftsRun) return;
    if (drafts && JSON.stringify(drafts) !== JSON.stringify(this.view.drafts)) this.publish({ drafts });
    this.draftsTimer = this.clock.setTimeout(() => void this.loadDrafts(), DRAFTS_EVERY);
  }

  close() {
    this.isClosed = true;
    this.clock.clearTimeout(this.draftsTimer);
    this.cleanups.forEach((cleanup) => cleanup());
    this.listeners.clear();
  }

  private async update(): Promise<void> {
    while (this.pending.size && !this.isClosed) {
      const ids = Array.from(this.pending);
      this.pending.clear();
      try {
        await this.advance(ids);
      } catch {
        // Tried again when the next commit is announced or the repository is looked at.
        if (!this.view.entries) this.publish({ failed: true });
      }
    }
    this.updating = null;
  }

  private async advance(ids: string[]) {
    const steps = (await Promise.all(ids.map(async (id) => ({ id, step: await this.options.loadStep(id) }))))
      .flatMap(({ id, step }) => (step && step.seq > this.seq ? [{ id, ...step }] : []))
      .sort((a, b) => a.seq - b.seq);
    if (!steps.length) return;

    let { entries, commitId } = this.view;
    for (const step of steps) {
      if (!entries || step.parentId !== commitId) {
        entries = null; // at least one commit in between is unknown
        break;
      }
      entries = applyStep(entries, step);
      commitId = step.id;
    }
    const last = steps[steps.length - 1];
    entries ??= await this.options.loadEntries(last.id);
    this.seq = last.seq;
    this.publish({ entries, commitId: last.id, failed: false });
    void this.loadDrafts();
  }

  private publish(change: Partial<FileListView>) {
    if (this.isClosed) return;
    const next = { ...this.view, ...change };
    if ((Object.keys(next) as (keyof FileListView)[]).every((key) => next[key] === this.view[key])) return;
    this.view = next;
    this.listeners.forEach((callback) => callback());
  }
}

/** The same array if no path came or went, so that nothing is drawn again. */
function applyStep(entries: TreeEntry[], { touched }: CommitStep): TreeEntry[] {
  const types = new Map(entries.map(({ path, type }) => [path, type]));
  const changed = touched.filter(({ path, type, isDeleted }) => (isDeleted ? types.has(path) : types.get(path) !== type));
  if (!changed.length) return entries;
  for (const { path, type, isDeleted } of changed) {
    if (isDeleted) types.delete(path);
    else types.set(path, type);
  }
  return Array.from(types, ([path, type]) => ({ path, type }));
}
