// Everything about one open file that isn't drawing it: the live draft, the committed version
// it is compared with, committing, and what happens when a commit from elsewhere ends the
// draft. Independent of React, so that it can be tested and so that several can be open.

import type { Awareness } from 'y-protocols/awareness';
import { CommitError, type CommittedDraft } from '@/lib/repo-client';
import { type Clock, systemClock } from './clock';
import {
  type CommitPlan,
  type FileVersion,
  MAX_COMMIT_ATTEMPTS,
  committedVersion,
  isTooLarge,
  planAfterRefusal,
  toFileContent,
} from './file-version';
import { parsePeerState } from './peers';
import type { CollabProvider, CollabStatus, StaleInfo } from './provider';
import type { CommitNotice, RepoFeed, RepoHead } from './repo-watcher';
import { DamagedDraftError, SeedOutdatedError, StoreRejectedError } from './store';
import { diffText, normalizeText } from './text';

/** From the database, unlike what peers say about themselves. */
export interface Person {
  id: string;
  name: string | null;
  avatar: string | null;
}

export interface PersonHere {
  id: string;
  /** False for someone who is only reading. */
  isEditor: boolean;
}

/** Why the text can't be changed right now. */
export type LockReason = 'opening' | 'read' | 'closed' | 'too_large' | 'forbidden' | 'missing';

/** The user's version of a draft that a commit from elsewhere has replaced. */
export interface DraftConflict {
  yours: string;
  /** `commit`: it was noticed while this user was committing. */
  cause: 'commit' | 'reset';
}

export interface FileSessionView {
  /** Bind the editor to its text. While null, show `base.text`. */
  live: CollabProvider | null;
  base: FileVersion;
  status: CollabStatus;
  lock: LockReason | null;
  /** Whether the text differs from the latest commit; the same for everyone in the file. */
  changed: boolean;
  /** Who made the changes. May lag behind `changed`. */
  changedBy: Person[];
  people: PersonHere[];
  committing: boolean;
  commitError: string | null;
  conflict: DraftConflict | null;
  /** The file was renamed or deleted; this is its last text here. */
  gone: { text: string; changed: boolean } | null;
  /** Leaving now would lose something. */
  unsafe: boolean;
}

export type CommitOutcome = 'committed' | 'unchanged' | 'conflict' | 'gone' | 'failed';

export interface FileSessionOptions {
  path: string;
  initial: FileVersion;
  canWrite: boolean;
  closed: boolean;
  userId: string | null;
  repo: RepoFeed;
  connect(base: FileVersion, canWrite: boolean): CollabProvider;
  /** The latest committed version; null if the file no longer exists. */
  loadFile(): Promise<FileVersion | null>;
  commit(request: {
    message: string;
    content: string;
    baseCommitId: string;
    docs: CommittedDraft[];
  }): Promise<string>;
  /** Who has uncommitted edits in this file. */
  loadEditors(): Promise<Person[]>;
  /** Ends the draft of this generation, for everyone. */
  resetDraft(generation: number): Promise<void>;
  /** Wait for this before opening, e.g. for an earlier session of the same file to be stored. */
  after?: Promise<unknown>;
  clock?: Clock;
}

/** Lets the session change the text through the editor, so that the user can undo it. */
export interface TextEditor {
  replaceText(text: string): void;
}

export interface TakenDraft {
  /** As it goes into a commit. */
  content: string;
  /** How much of the draft that is. */
  doc: CommittedDraft;
  /** Who has uncommitted edits in it. */
  editors: Person[];
}

const REOPEN_DELAY = 5_000;
const MAX_SEED_RETRIES = 3;
const LOADING: CollabStatus = { state: 'loading', connected: false, unsaved: false, error: null };

export class FileSession {
  private readonly clock: Clock;
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(message: string) => void>();
  private readonly cleanups: (() => void)[] = [];
  private providerCleanups: (() => void)[] = [];

  private provider: CollabProvider | null = null;
  private base: FileVersion;
  /** Number of the commit that `base` belongs to, if an announcement told us. */
  private baseSeq: number | null = null;
  private closed: boolean;
  private refusal: 'forbidden' | 'missing' | null = null;
  private openError: Error | null = null;
  private seedRetries = 0;
  /** Text of an ended draft, until the new one is there to compare it with. */
  private lost: DraftConflict | null = null;
  private conflicts: DraftConflict[] = [];
  private gone: FileSessionView['gone'] = null;
  private changed = false;
  private changedBy: Person[] = [];
  private people: PersonHere[] = [];
  private committing = false;
  private commitError: string | null = null;

  private editor: TextEditor | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private reopenTimer: unknown = null;
  private editorsTimer: unknown = null;
  private destroyed: Promise<boolean> | null = null;
  private view: FileSessionView;

  constructor(private readonly options: FileSessionOptions) {
    this.clock = options.clock ?? systemClock;
    this.base = options.initial;
    this.closed = options.closed;
    this.view = this.buildView();
    this.cleanups.push(
      options.repo.onCommit((notice) => this.handleCommit(notice)),
      options.repo.onHead((head) => this.handleHead(head))
    );
    void this.serial(async () => {
      await options.after?.catch(() => {});
      this.start();
    });
    // The page may have come out of a cache.
    options.repo.check();
  }

  // ---- Public API ----

  get path() {
    return this.options.path;
  }

  getView = (): FileSessionView => this.view;

  subscribe = (callback: () => void): (() => void) => {
    this.listeners.add(callback);
    return () => void this.listeners.delete(callback);
  };

  /** One-off messages, such as "Ada committed this file". */
  onNotice(callback: (message: string) => void): () => void {
    this.noticeListeners.add(callback);
    return () => void this.noticeListeners.delete(callback);
  }

  setEditor(editor: TextEditor | null) {
    this.editor = editor;
  }

  /** Saves the shared text as a commit. Problems are described in the view. */
  async commit(message: string): Promise<CommitOutcome> {
    if (this.committing || this.destroyed) return 'failed';
    this.committing = true;
    this.commitError = null;
    this.publish();
    try {
      return await this.serial(() => this.runCommit(message));
    } catch (error) {
      return this.failCommit(error instanceof Error ? error.message : 'Could not save the file');
    } finally {
      this.committing = false;
      this.publish();
    }
  }

  /**
   * The draft as it is in the store, for a commit that is put together elsewhere, such as a
   * rename: `doc` goes into its list of drafts. Null if there is none that this user could save.
   */
  takeDraft(): Promise<TakenDraft | null> {
    return this.serial(async () => {
      if (this.destroyed || !this.provider?.isReady || this.lock) return null;
      const editors = await this.options.loadEditors().catch(() => this.changedBy);
      const { provider } = this;
      if (!(await provider?.flush()) || !provider?.isReady) {
        throw new Error(`The latest edits of ${this.options.path} couldn’t be stored. Try again in a moment.`);
      }
      // Together, as in runCommit().
      const text = provider.text.toString();
      const doc = { path: this.options.path, ...provider.cursor! };
      return { content: toFileContent(text, this.base), doc, editors };
    });
  }

  /** Goes back to the last commit, for everyone. The user can undo it. */
  discardChanges() {
    this.replaceText(this.base.text);
  }

  /** Puts the user's version in place of the new one; `cause: 'commit'` also commits it. */
  async keepMine(message: string): Promise<CommitOutcome | null> {
    const conflict = this.conflicts[0];
    if (!conflict || !this.view.live || this.view.lock) return null;
    this.replaceText(conflict.yours);
    this.dropMine();
    return conflict.cause === 'commit' ? this.commit(message) : null;
  }

  dropMine() {
    this.conflicts = this.conflicts.slice(1);
    this.publish();
  }

  dismissCommitError() {
    this.commitError = null;
    this.publish();
  }

  retry() {
    this.refusal = null;
    this.seedRetries = 0;
    if (this.openError || !this.provider) this.reopen();
    else this.provider.retry();
    this.options.repo.check();
    this.publish();
  }

  /** Ends a live draft that can't be read any more, for everyone, and starts one from the latest commit. */
  async startOver(): Promise<void> {
    const error = this.provider?.getStatus().error;
    if (!(error instanceof DamagedDraftError) || this.destroyed) return;
    await this.options.resetDraft(error.generation);
    if (this.provider?.isReady && this.changed) this.lost = { yours: this.provider.text.toString(), cause: 'reset' };
    this.reopen();
  }

  /** Resolves once the last edits are stored (true) or have failed to be. */
  destroy(): Promise<boolean> {
    if (this.destroyed) return this.destroyed;
    this.cleanups.forEach((cleanup) => cleanup());
    this.clock.clearTimeout(this.reopenTimer);
    this.clock.clearTimeout(this.editorsTimer);
    this.destroyed = this.releaseProvider();
    this.listeners.clear();
    this.noticeListeners.clear();
    return this.destroyed;
  }

  // ---- Opening the draft ----

  /** One thing at a time: commits, following upstream and reopening all replace `base`. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  private get mayWrite() {
    return this.options.canWrite && !this.closed && !this.refusal;
  }

  private start() {
    if (this.destroyed || this.provider || isTooLarge(this.base)) return this.publish();
    const provider = this.options.connect(this.base, this.mayWrite);
    this.provider = provider;
    const onText = () => this.handleText();
    const onPeople = () => this.readPeople(provider.awareness);
    provider.text.observe(onText);
    provider.awareness.on('change', onPeople);
    this.providerCleanups = [
      () => provider.text.unobserve(onText),
      () => provider.awareness.off('change', onPeople),
      provider.onViewers(onPeople),
      provider.on('status', () => this.handleStatus()),
      provider.on('ready', () => this.handleReady()),
      provider.on('stale', (info) => this.handleStale(info)),
    ];
    this.handleStatus();
  }

  private releaseProvider(): Promise<boolean> {
    this.providerCleanups.forEach((cleanup) => cleanup());
    this.providerCleanups = [];
    const { provider } = this;
    this.provider = null;
    this.people = [];
    return provider ? provider.destroy() : Promise.resolve(true);
  }

  /** Starts over with the latest committed version. */
  private reopen() {
    this.clock.clearTimeout(this.reopenTimer);
    void this.serial(async () => {
      if (this.destroyed) return;
      const released = this.releaseProvider();
      this.publish();
      await released;
      try {
        const upstream = await this.options.loadFile();
        if (this.destroyed) return;
        this.openError = null;
        if (!upstream) return this.markGone(this.lost?.yours ?? this.base.text);
        this.setBase(upstream);
        this.gone = null;
        this.start();
      } catch (error) {
        if (this.destroyed) return;
        this.openError = error instanceof Error ? error : new Error(String(error));
        this.reopenTimer = this.clock.setTimeout(() => this.reopen(), REOPEN_DELAY);
        this.publish();
      }
    });
  }

  private handleReady() {
    this.seedRetries = 0;
    const text = this.provider!.text.toString();
    if (this.lost && this.lost.yours !== text) this.conflicts = [...this.conflicts, this.lost];
    this.lost = null;
    this.publish();
    if (this.changed) this.loadEditorsSoon(0);
  }

  private handleStatus() {
    const error = this.provider?.getStatus().error;
    if (error instanceof SeedOutdatedError) {
      // Bounded: a file whose recorded hash is wrong would never be accepted.
      if (this.seedRetries++ < MAX_SEED_RETRIES) return this.reopen();
    } else if (error instanceof StoreRejectedError) {
      if (error.reason === 'closed') this.closed = true;
      else if (error.reason === 'forbidden' || error.reason === 'missing') this.refusal = error.reason;
      // It couldn't start a draft. Reading is probably still allowed.
      if (this.provider!.canWrite && !this.provider!.isReady && !this.mayWrite && this.refusal !== 'missing') {
        return this.reopen();
      }
    }
    this.publish();
  }

  /** The draft was ended by a commit that wasn't made from it. */
  private handleStale(info: StaleInfo) {
    if (this.provider!.canWrite && info.text !== this.base.text) {
      this.lost = { yours: info.text, cause: this.committing ? 'commit' : 'reset' };
    }
    this.reopen();
  }

  // ---- Following upstream ----

  private handleHead(head: RepoHead) {
    if (!head) {
      this.refusal = 'missing';
      return this.publish();
    }
    if (this.refusal === 'missing') this.refusal = null;
    if (head.closed !== this.closed) {
      this.closed = head.closed;
      // A provider that was opened for reading stays that way.
      if (!head.closed && this.options.canWrite) {
        if (this.provider?.canWrite) this.provider.retry();
        else this.reopen();
      }
    }
    if (this.openError) this.reopen();
    else if (head.commitId !== this.base.commitId) this.follow();
    this.publish();
  }

  private handleCommit(notice: CommitNotice) {
    const { commitId, seq, committer, paths, drafts } = notice;
    if (paths && !paths.includes(this.options.path)) {
      if (this.baseSeq !== null && seq === this.baseSeq + 1) {
        this.setBase({ ...this.base, commitId }, seq);
        return this.publish();
      }
      // Announcements before this one were missed, so this file may have changed as well.
      return this.follow(notice);
    }
    const draft = drafts.find(({ path }) => path === this.options.path);
    const generation = this.provider?.cursor?.generation;
    if (draft && generation !== undefined && draft.generation !== generation) this.provider!.checkStore();
    this.follow(notice);
    if (paths && committer.id !== this.options.userId) {
      const message = `${committer.name ?? 'Someone'} committed ${this.options.path}`;
      this.noticeListeners.forEach((callback) => callback(message));
    }
  }

  private follow(notice?: CommitNotice) {
    void this.serial(async () => {
      if (this.destroyed || this.openError) return;
      if (notice?.commitId === this.base.commitId) {
        this.baseSeq = notice.seq; // our own commit
        return;
      }
      const upstream = await this.options.loadFile();
      if (this.destroyed) return;
      const seq = upstream && upstream.commitId === notice?.commitId ? notice.seq : null;
      if (!upstream) {
        this.markGone(this.lost?.yours ?? this.provider?.text.toString() ?? this.base.text);
      } else if (this.gone) {
        // It is back, for example because the rename was reverted.
        if (this.gone.changed) this.lost = { yours: this.gone.text, cause: 'reset' };
        this.reopen();
      } else if (upstream.blobSha === this.base.blobSha) {
        this.setBase({ ...this.base, commitId: upstream.commitId }, seq);
      } else if (!this.provider?.isReady || (await this.provider.flush())) {
        // The draft lives on, so the commit was made from it and our text contains it.
        this.setBase(upstream, seq);
      }
      // Otherwise the draft has ended, and reopen() is next; or the store can't be reached, and
      // the next check finds that we are still behind.
      this.publish();
    }).catch(() => {}); // the same
  }

  private setBase(base: FileVersion, seq: number | null = null) {
    this.base = base;
    this.baseSeq = seq;
  }

  private markGone(text: string) {
    // Noticed twice, by the ended draft and by the commit. Only the first still had the text.
    if (this.gone) return this.publish();
    if (this.provider?.isReady) text = this.provider.text.toString();
    const undecided = this.conflicts.shift()?.yours;
    if (undecided !== undefined) text = undecided;
    this.gone = { text, changed: this.options.canWrite && text !== this.base.text };
    this.lost = null;
    void this.releaseProvider();
    this.publish();
  }

  // ---- Committing ----

  private failCommit(message: string): CommitOutcome {
    this.commitError = message;
    return 'failed';
  }

  private async runCommit(message: string): Promise<CommitOutcome> {
    const editors = await this.options.loadEditors().catch(() => this.changedBy);
    const signed = withCoAuthors(message, editors.filter(({ id }) => id !== this.options.userId));
    let upstream: FileVersion | null = null;
    for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt++) {
      const { provider } = this;
      // handleStale() has kept the text and offers it when the new draft is there.
      if (provider?.getStatus().state === 'stale') return 'conflict';
      if (this.destroyed || !provider?.isReady || this.lock) {
        return this.failCommit('This file isn’t open for editing.');
      }
      if (!(await provider.flush())) {
        const { state, error } = provider.getStatus();
        if (state === 'stale') return 'conflict';
        return this.failCommit(`Your latest edits couldn’t be stored: ${error?.message ?? 'the connection was lost'}`);
      }
      if (upstream) this.setBase(upstream);

      // Together, without waiting in between: the cursor says how much of the draft this is.
      const text = provider.text.toString();
      const cursor = provider.cursor!;
      if (text === this.base.text) return 'unchanged';
      const content = toFileContent(text, this.base);
      try {
        const commitId = await this.options.commit({
          message: signed,
          content,
          baseCommitId: this.base.commitId,
          docs: [{ path: this.options.path, ...cursor }],
        });
        this.setBase(committedVersion(commitId, content));
        return 'committed';
      } catch (error) {
        const plan = await this.plan(error, attempt);
        if (plan.do === 'stop') return this.failCommit(plan.message);
        if (plan.do === 'gone') {
          this.markGone(text);
          return 'gone';
        }
        if (plan.do === 'retry') this.setBase(plan.base);
        else upstream = plan.upstream; // only adopted once flush() finds the draft alive
      }
    }
    return this.failCommit('Could not save the file');
  }

  private async plan(error: unknown, attempt: number): Promise<CommitPlan> {
    if (error instanceof CommitError && error.message === 'project is closed') this.closed = true;
    const isBehind = error instanceof CommitError && error.code === 'stale_parent';
    const upstream = isBehind ? await this.options.loadFile() : null;
    return planAfterRefusal(error, { base: this.base, upstream, attempt });
  }

  private replaceText(target: string) {
    const { live, lock } = this.view;
    if (!live || lock) return;
    if (this.editor) return this.editor.replaceText(target);
    const edit = diffText(live.text.toString(), normalizeText(target));
    if (!edit) return;
    live.doc.transact(() => {
      live.text.delete(edit.start, edit.deleteCount);
      live.text.insert(edit.start, edit.insert);
    });
  }

  // ---- View ----

  private handleText() {
    if (!this.provider?.isReady) return;
    this.publish();
    if (this.changed) this.loadEditorsSoon();
  }

  /** Edits reach the database after a moment, so there is no hurry. */
  private loadEditorsSoon(delay = this.changedBy.length ? 10_000 : 2_500) {
    if (this.editorsTimer !== null || this.destroyed) return;
    this.editorsTimer = this.clock.setTimeout(async () => {
      const editors = await this.options.loadEditors().catch(() => null);
      this.editorsTimer = null;
      if (this.destroyed || !editors) return;
      this.changedBy = editors;
      this.publish();
    }, delay);
  }

  private readPeople(awareness: Awareness) {
    const people = new Map<string, PersonHere>();
    this.provider?.viewers.forEach((id) => people.set(id, { id, isEditor: false }));
    awareness.getStates().forEach((value, clientId) => {
      const id = parsePeerState(value)?.user.id;
      const isEditor = clientId !== awareness.clientID || !!this.provider?.canWrite;
      if (id && (isEditor || !people.has(id))) people.set(id, { id, isEditor });
    });
    const next = Array.from(people.values()).sort((a, b) => (a.id < b.id ? -1 : 1));
    if (JSON.stringify(next) === JSON.stringify(this.people)) return;
    this.people = next;
    this.publish();
  }

  private get lock(): LockReason | null {
    if (this.refusal) return this.refusal;
    if (isTooLarge(this.base)) return 'too_large';
    if (!this.options.canWrite) return 'read';
    if (this.closed) return 'closed';
    return this.provider?.isReady && this.provider.canWrite ? null : 'opening';
  }

  private readStatus(): CollabStatus {
    if (this.provider) return this.provider.getStatus();
    if (this.openError) return { ...LOADING, state: 'offline', error: this.openError };
    return isTooLarge(this.base) ? { ...LOADING, state: 'waiting' } : LOADING;
  }

  private buildView(): FileSessionView {
    const live = this.provider?.isReady ? this.provider : null;
    this.changed = !!live && differs(live, this.base.text);
    if (!this.changed && this.changedBy.length) this.changedBy = [];
    const status = this.readStatus();
    return {
      live,
      base: this.base,
      status,
      lock: this.lock,
      changed: this.changed,
      changedBy: this.changedBy,
      people: this.people,
      committing: this.committing,
      commitError: this.commitError,
      conflict: this.conflicts[0] ?? null,
      gone: this.gone,
      unsafe: status.unsaved || !!this.lost || this.conflicts.length > 0 || !!this.gone?.changed,
    };
  }

  private publish() {
    if (this.destroyed) return;
    const next = this.buildView();
    const keys = Object.keys(next) as (keyof FileSessionView)[];
    if (keys.every((key) => next[key] === this.view[key])) return;
    this.view = next;
    this.listeners.forEach((callback) => callback());
  }
}

/** A commit has one committer, but may contain edits by several people. */
export function withCoAuthors(message: string, others: Person[]): string {
  const names = others.flatMap(({ name }) => (name ? [`Co-authored-by: ${name}`] : []));
  return names.length ? `${message}\n\n${names.join('\n')}` : message;
}

/** Runs on every keystroke, hence the length first. */
const differs = ({ text }: CollabProvider, base: string) =>
  text.length !== base.length || text.toString() !== base;
