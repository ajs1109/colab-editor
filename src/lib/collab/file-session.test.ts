import { describe, expect, it, vi } from 'vitest';
import { CommitError, type CommittedDraft } from '@/lib/repo-client';
import { ManualClock } from './clock';
import { FileSession, type FileSessionOptions, type Person } from './file-session';
import { type FileVersion, toFileVersion } from './file-version';
import { CollabProvider } from './provider';
import type { CommitNotice, RepoFeed, RepoHead } from './repo-watcher';
import { describeStatus } from './session-status';
import { type CollabStore, MemoryCollabServer, MemoryCollabStore, SeedOutdatedError, StoreRejectedError } from './store';
import { sha256Hex } from './supabase-transport';
import { MemoryHub } from './transport';

const PATH = 'src/a.ts';

/** One repository with one file, following the rules of create_commit in 0007_collab.sql. */
class FakeRepo {
  readonly clock = new ManualClock();
  readonly hub = new MemoryHub({ clock: this.clock });
  readonly server = new MemoryCollabServer();
  content: string | null;
  seq = 1;
  closed = false;
  announce = true;
  offline = false;
  /** Runs just before the next commit is checked. */
  beforeCommit: (() => void) | null = null;
  readonly messages: string[] = [];
  readonly feeds: { commit: Set<(n: CommitNotice) => void>; head: Set<(h: RepoHead) => void> }[] = [];

  constructor(content = 'one\ntwo\n') {
    this.content = content;
  }

  get head() {
    return `c${this.seq}`;
  }

  /** A commit from outside the live draft, which ends it. Null content: a deletion or rename. */
  commitElsewhere(content: string | null, by = 'eve') {
    this.content = content;
    this.server.reset(null);
    this.seq++;
    this.tell([PATH], by);
  }

  commitOtherFile() {
    this.seq++;
    this.tell(['other.ts'], 'eve');
  }

  commitDraft(message: string, content: string, baseCommitId: string, docs: CommittedDraft[], by: string) {
    this.beforeCommit?.();
    this.beforeCommit = null;
    if (this.closed) throw new CommitError('project is closed', 403);
    if (baseCommitId !== this.head) throw new CommitError('changed', 409, 'stale_parent');
    const draft = this.server.open(null);
    if (!draft || draft.generation !== docs[0].generation) throw new CommitError('reset', 409, 'stale_generation', [PATH]);
    if (docs[0].seq > draft.seq) throw new Error('seq does not exist yet');
    this.content = content;
    this.messages.push(message);
    this.seq++;
    this.tell([PATH], by);
    return this.head;
  }

  private tell(paths: string[], by: string) {
    if (!this.announce) return;
    const generation = this.server.open(null)?.generation;
    const notice: CommitNotice = {
      commitId: this.head,
      seq: this.seq,
      committer: { id: by, name: by },
      paths,
      drafts: paths.includes(PATH) ? [{ path: PATH, generation: generation ?? 99 }] : [],
    };
    this.feeds.forEach(({ commit }) => {
      this.clock.setTimeout(() => commit.forEach((callback) => callback(notice)), 30);
    });
  }

  checkHeads() {
    this.feeds.forEach(({ head }) => head.forEach((callback) => callback({ commitId: this.head, closed: this.closed })));
  }

  version(): FileVersion | null {
    return this.content === null ? null : toFileVersion(this.content, sha256Hex(this.content), this.head);
  }

  open(id: string, overrides: Partial<FileSessionOptions> = {}) {
    const feed = { commit: new Set<(n: CommitNotice) => void>(), head: new Set<(h: RepoHead) => void>() };
    this.feeds.push(feed);
    const repo: RepoFeed = {
      onCommit: (callback) => (feed.commit.add(callback), () => void feed.commit.delete(callback)),
      onHead: (callback) => (feed.head.add(callback), () => void feed.head.delete(callback)),
      check: () => {},
    };
    const later = <T>(work: () => T) =>
      new Promise<T>((resolve, reject) => {
        this.clock.setTimeout(() => {
          if (this.offline) return reject(new TypeError('Failed to fetch'));
          try {
            resolve(work());
          } catch (error) {
            reject(error);
          }
        }, 20);
      });
    const stores: MemoryCollabStore[] = [];
    const editors: Person[] = [{ id, name: id, avatar: null }];
    const session = new FileSession({
      path: PATH,
      initial: this.version()!,
      canWrite: true,
      closed: this.closed,
      userId: id,
      repo,
      clock: this.clock,
      connect: (base, canWrite) => {
        const store = new MemoryCollabStore(this.server, { clock: this.clock });
        stores.push(store);
        const checked: CollabStore = {
          open: async (seed, since) => {
            if (seed && !this.server.open(null)) {
              if (this.closed) throw new StoreRejectedError('closed', 'closed');
              if (base.blobSha !== this.version()?.blobSha) throw new SeedOutdatedError();
            }
            return store.open(seed, since);
          },
          push: async (...args) => {
            if (this.closed) throw new StoreRejectedError('closed', 'closed');
            return store.push(...args);
          },
          compact: (...args) => store.compact(...args),
        };
        return new CollabProvider({
          transport: this.hub.connect(), store: checked, canWrite, user: { id, name: id },
          initialText: base.text, clock: this.clock, random: () => 0.5, page: null,
        });
      },
      loadFile: () => later(() => this.version()),
      commit: ({ message, content, baseCommitId, docs }) =>
        later(() => this.commitDraft(message, content, baseCommitId, docs, id)),
      resetDraft: (generation) => later(() => {
        if (this.server.open(null)?.generation === generation) this.server.reset();
      }),
      loadEditors: async () => editors,
      ...overrides,
    });
    const text = () => session.getView().live?.text.toString() ?? null;
    const type = (what: string, at = 0) => session.getView().live!.text.insert(at, what);
    return { session, text, type, stores, view: () => session.getView() };
  }

  async settle<T>(promise: Promise<T>): Promise<T> {
    await this.clock.advance(1_000);
    return promise;
  }
}

describe('editing', () => {
  it('opens, notices changes for everyone alike, and says who made them', async () => {
    const repo = new FakeRepo();
    const [a, b] = [repo.open('ada'), repo.open('bob')];
    expect(a.view()).toMatchObject({ lock: 'opening', live: null });
    await repo.clock.advance(1_000);
    expect(a.view()).toMatchObject({ lock: null, changed: false, unsafe: false });
    a.type('// ');
    expect(a.view()).toMatchObject({ changed: true, unsafe: true });
    await repo.clock.advance(5_000);
    expect([a.view().changed, b.view().changed]).toEqual([true, true]);
    // Leaving is safe once the draft is stored.
    expect([a.view().unsafe, b.view().unsafe]).toEqual([false, false]);
    expect(b.view().changedBy).toEqual([{ id: 'bob', name: 'bob', avatar: null }]);
    expect(b.view().people.map(({ id }) => id)).toEqual(['ada', 'bob']);

    b.session.discardChanges();
    await repo.clock.advance(1_000);
    expect(a.text()).toBe('one\ntwo\n');
    expect(a.view()).toMatchObject({ changed: false, changedBy: [] });
  });

  it('commits the shared text once, for everyone', async () => {
    const repo = new FakeRepo('one\r\ntwo\r\n');
    const [a, b] = [repo.open('ada'), repo.open('bob')];
    const notices = vi.fn();
    b.session.onNotice(notices);
    await repo.clock.advance(1_000);
    b.type('b');
    await repo.clock.advance(200);
    a.type('a');
    expect(await repo.settle(a.session.commit('Mine'))).toBe('committed');
    expect(repo.content).toBe('abone\r\ntwo\r\n');
    expect(repo.messages).toEqual(['Mine']);
    expect([a.view().changed, b.view().changed]).toEqual([false, false]);
    expect(b.view().base.commitId).toBe('c2');
    expect(notices).toHaveBeenCalledWith('ada committed src/a.ts');
    // Both go on in the same draft.
    b.type('!');
    expect(await repo.settle(b.session.commit('Next'))).toBe('committed');
    expect(repo.content).toBe('!abone\r\ntwo\r\n');
    expect(await repo.settle(a.session.commit('Again'))).toBe('unchanged');
  });

  it('two people committing at the same moment lose nothing and see no conflict', async () => {
    const repo = new FakeRepo();
    const [a, b] = [repo.open('ada'), repo.open('bob')];
    await repo.clock.advance(1_000);
    a.type('A');
    b.type('B');
    const commits = [a.session.commit('A'), b.session.commit('B')];
    await repo.clock.advance(2_000);
    const outcomes = await Promise.all(commits);
    expect(outcomes).toContain('committed');
    expect(outcomes).not.toContain('conflict');
    expect(repo.content).toMatch(/^(AB|BA)one/);
    expect([a.view().changed, b.view().changed]).toEqual([false, false]);
  });

  it('commits on top of a commit that changed other files', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('A');
    repo.announce = false;
    repo.commitOtherFile();
    expect(await repo.settle(a.session.commit('A'))).toBe('committed');
    expect(repo.content).toBe('Aone\ntwo\n');
  });

  it('gives up if others keep committing', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada', {
      commit: async () => {
        throw new CommitError('changed', 409, 'stale_parent');
      },
    });
    await repo.clock.advance(1_000);
    a.type('A');
    expect(await repo.settle(a.session.commit('A'))).toBe('failed');
    expect(a.view().commitError).toMatch(/Try again/);
  });

  it('does not commit what the store does not have', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('A');
    a.stores[0].mode = 'fail';
    expect(await repo.settle(a.session.commit('A'))).toBe('failed');
    expect(a.view().commitError).toMatch(/couldn’t be stored/);
    expect(a.view().unsafe).toBe(true);
    expect(repo.seq).toBe(1);
  });
});

it('names the others whose edits are in a commit', async () => {
  const repo = new FakeRepo();
  const loadEditors = async () => [{ id: 'bob', name: 'bob', avatar: null }, { id: 'ada', name: 'ada', avatar: null }];
  const a = repo.open('ada', { loadEditors });
  await repo.clock.advance(1_000);
  a.type('A');
  await repo.settle(a.session.commit('Fix it'));
  expect(repo.messages).toEqual(['Fix it\n\nCo-authored-by: bob']);
});

it('keeps the line endings of the lines that nobody touched', async () => {
  const repo = new FakeRepo('one\r\ntwo\nthree\r\n');
  const a = repo.open('ada');
  await repo.clock.advance(1_000);
  a.type('new\n', 4);
  await repo.settle(a.session.commit('1'));
  expect(repo.content).toBe('one\r\nnew\r\ntwo\nthree\r\n');
  a.type('x', 8);
  await repo.settle(a.session.commit('2'));
  expect(repo.content).toBe('one\r\nnew\r\nxtwo\r\nthree\r\n');
});

describe('taking the draft for a commit made elsewhere', () => {
  it('stores the last edits first, and says how much of the draft the text is', async () => {
    const repo = new FakeRepo('one\r\ntwo\r\n');
    const loadEditors = async () => [{ id: 'bob', name: 'bob', avatar: null }];
    const [a, b] = [repo.open('ada', { loadEditors }), repo.open('bob')];
    await repo.clock.advance(1_000);
    b.type('b');
    await repo.clock.advance(200);
    a.type('a');
    const draft = await repo.settle(a.session.takeDraft());
    expect(draft).toEqual({
      content: 'abone\r\ntwo\r\n',
      doc: { path: PATH, generation: repo.server.open(null)!.generation, seq: repo.server.open(null)!.seq },
      editors: [{ id: 'bob', name: 'bob', avatar: null }],
    });
    expect(a.view()).toMatchObject({ unsafe: false, committing: false });
  });

  it('fails if they cannot be stored, and gives nothing to someone who may not save it', async () => {
    const repo = new FakeRepo();
    const [a, reader] = [repo.open('ada'), repo.open('rita', { canWrite: false })];
    await repo.clock.advance(1_000);
    expect(await repo.settle(reader.session.takeDraft())).toBeNull();
    a.type('a');
    a.stores[0].mode = 'fail';
    const taken = a.session.takeDraft().catch((error: Error) => error.message);
    expect(await repo.settle(taken)).toMatch(/couldn’t be stored/);
  });
});

describe('a commit from elsewhere', () => {
  it('replaces an unchanged file without asking', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    repo.commitElsewhere('new\n');
    await repo.clock.advance(1_000);
    expect(a.text()).toBe('new\n');
    expect(a.view()).toMatchObject({ changed: false, conflict: null, lock: null, unsafe: false });
    a.type('A');
    expect(await repo.settle(a.session.commit('A'))).toBe('committed');
  });

  it.each([true, false])('that is found while committing leaves the choice to the user (announced: %s)', async (announce) => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    repo.announce = announce;
    repo.commitElsewhere('theirs\n');
    expect(await repo.settle(a.session.commit('A'))).toBe('conflict');
    expect(repo.content).toBe('theirs\n');
    expect(a.text()).toBe('theirs\n');
    expect(a.view()).toMatchObject({ unsafe: true, conflict: { yours: 'mine one\ntwo\n', cause: 'commit' } });

    expect(await repo.settle(a.session.keepMine('On top'))).toBe('committed');
    expect(repo.content).toBe('mine one\ntwo\n');
    expect(a.view()).toMatchObject({ conflict: null, changed: false, unsafe: false });
  });

  it('that lands during the commit request does too', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    repo.beforeCommit = () => repo.commitElsewhere('theirs\n');
    expect(await repo.settle(a.session.commit('A'))).toBe('conflict');
    expect(a.view().conflict).toEqual({ yours: 'mine one\ntwo\n', cause: 'commit' });
    a.session.dropMine();
    expect(a.view()).toMatchObject({ conflict: null, changed: false });
    expect(a.text()).toBe('theirs\n');
    expect(repo.content).toBe('theirs\n');
  });

  it('that is announced before the refusal is understood does too', async () => {
    const repo = new FakeRepo();
    const slow = () => new Promise<void>((resolve) => void repo.clock.setTimeout(resolve, 400));
    const a = repo.open('ada', { loadFile: () => slow().then(() => repo.version()) });
    await repo.clock.advance(1_000);
    a.type('mine ');
    repo.beforeCommit = () => repo.commitElsewhere('theirs\n');
    const outcome = a.session.commit('A');
    await repo.clock.advance(3_000);
    expect(await outcome).toBe('conflict');
    expect(a.view()).toMatchObject({ commitError: null, conflict: { yours: 'mine one\ntwo\n', cause: 'commit' } });
  });

  it('is announced: edits are offered back as an uncommitted change', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    await repo.clock.advance(3_000);
    repo.commitElsewhere('theirs\n');
    await repo.clock.advance(1_000);
    expect(a.view().conflict).toEqual({ yours: 'mine one\ntwo\n', cause: 'reset' });
    expect(await a.session.keepMine('')).toBeNull();
    expect(a.text()).toBe('mine one\ntwo\n');
    expect(repo.content).toBe('theirs\n');
    expect(a.view()).toMatchObject({ changed: true, conflict: null });
  });

  it('is found by looking at the repository if the announcement was lost', async () => {
    const repo = new FakeRepo();
    const [a, b] = [repo.open('ada'), repo.open('bob')];
    await repo.clock.advance(1_000);
    repo.announce = false;
    a.type('A');
    await repo.settle(a.session.commit('A'));
    expect(b.view().changed).toBe(true);
    repo.checkHeads();
    await repo.clock.advance(1_000);
    expect(b.view()).toMatchObject({ changed: false, base: { commitId: 'c2' } });

    // A missed commit of this file must not be hidden by a later one of another file.
    a.type('B');
    await repo.settle(a.session.commit('B'));
    repo.announce = true;
    repo.commitOtherFile();
    await repo.clock.advance(1_000);
    expect(b.view()).toMatchObject({ changed: false, base: { commitId: 'c4', text: 'BAone\ntwo\n' } });
  });

  it('is found when a page from a cache opens', async () => {
    const repo = new FakeRepo();
    const old = repo.version()!;
    repo.commitElsewhere('new\n');
    const a = repo.open('ada', { initial: old });
    await repo.clock.advance(2_000);
    expect(a.text()).toBe('new\n');
    expect(a.view()).toMatchObject({ changed: false, lock: null });
  });
});

describe('a renamed or deleted file', () => {
  it('still offers a version that was waiting for a decision', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    repo.commitElsewhere('theirs\n');
    await repo.clock.advance(3_000);
    expect(a.view().conflict).not.toBeNull();
    repo.commitElsewhere(null);
    await repo.clock.advance(3_000);
    expect(a.view()).toMatchObject({ gone: { text: 'mine one\ntwo\n', changed: true }, conflict: null, unsafe: true });
  });

  it.each([0, 10, 25, 60, 500])('keeps uncommitted edits, whichever way it is noticed first (loading takes %s ms)', async (ms) => {
    const repo = new FakeRepo();
    const slow = () => new Promise<void>((resolve) => void repo.clock.setTimeout(resolve, ms));
    const a = repo.open('ada', { loadFile: () => slow().then(() => repo.version()) });
    await repo.clock.advance(1_000);
    a.type('mine ');
    await repo.clock.advance(3_000);
    repo.commitElsewhere(null);
    for (let i = 0; i < 20; i++) {
      await repo.clock.advance(500);
      repo.checkHeads();
    }
    expect(a.view().gone).toEqual({ text: 'mine one\ntwo\n', changed: true });
    expect(a.view().unsafe).toBe(true);
  });

  it('is reported, with the text, and comes back', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    await repo.clock.advance(3_000);
    repo.commitElsewhere(null);
    await repo.clock.advance(1_000);
    expect(a.view()).toMatchObject({ live: null, lock: 'opening', gone: { text: 'mine one\ntwo\n', changed: true }, unsafe: true });
    expect(await repo.settle(a.session.commit('A'))).toBe('failed');

    repo.commitElsewhere('back\n');
    await repo.clock.advance(1_000);
    expect(a.text()).toBe('back\n');
    expect(a.view()).toMatchObject({ gone: null, conflict: { yours: 'mine one\ntwo\n' } });
  });

  it('is noticed while committing', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    repo.beforeCommit = () => {
      repo.announce = false;
      repo.commitElsewhere(null);
    };
    expect(await repo.settle(a.session.commit('A'))).toBe('gone');
    expect(a.view().gone).toEqual({ text: 'mine one\ntwo\n', changed: true });
  });
});

describe('reading', () => {
  it('shows the committed file, then the draft as soon as there is one', async () => {
    const repo = new FakeRepo();
    const reader = repo.open('rita', { canWrite: false });
    await repo.clock.advance(1_000);
    expect(reader.view()).toMatchObject({ live: null, lock: 'read', status: { state: 'waiting' } });
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('A');
    await repo.clock.advance(5_000);
    expect(reader.text()).toBe('Aone\ntwo\n');
    expect(reader.view()).toMatchObject({ lock: 'read', changed: true, unsafe: false });
    repo.commitElsewhere('new\n');
    await repo.clock.advance(3_000);
    expect(reader.view()).toMatchObject({ conflict: null, base: { text: 'new\n' } });
    expect(reader.text() ?? 'new\n').toBe('new\n');
  });

  it('does not open files that are too large to edit', async () => {
    const repo = new FakeRepo('x'.repeat(1_048_577));
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    expect(a.view()).toMatchObject({ live: null, lock: 'too_large' });
    expect(a.stores).toHaveLength(0);
  });
});

describe('a draft that cannot be read', () => {
  it('can be ended, by those who may edit', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    await repo.clock.advance(3_000);
    const { generation, seq } = repo.server.open(null)!;
    repo.server.compact(generation, new Uint8Array([9, 9, 9]), seq);

    const [b, reader] = [repo.open('bob'), repo.open('eve', { canWrite: false })];
    await repo.clock.advance(1_000);
    expect(describeStatus(b.view())).toMatchObject({ label: 'The live draft is damaged', canStartOver: true });
    expect(describeStatus(reader.view())).toMatchObject({ label: 'The live draft is damaged', canStartOver: false });
    b.session.retry();
    await repo.clock.advance(1_000);
    expect(b.text()).toBeNull();

    await repo.settle(b.session.startOver());
    await repo.clock.advance(1_000);
    expect(b.view()).toMatchObject({ lock: null, changed: false });
    expect(b.text()).toBe('one\ntwo\n');
    // Whoever still had it open gets their text back.
    await repo.clock.advance(5_000);
    expect(a.view()).toMatchObject({ lock: null, conflict: { yours: 'mine one\ntwo\n', cause: 'reset' } });
    // Harmless when there is nothing to repair.
    await b.session.startOver();
    expect(b.view().lock).toBeNull();
  });
});

describe('closing, retrying, leaving', () => {
  it('locks when the repository is closed and unlocks when it is reopened', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    repo.closed = true;
    a.type('A');
    await repo.clock.advance(3_000);
    expect(a.view()).toMatchObject({ lock: 'closed', unsafe: true });
    expect(describeStatus(a.view())).toMatchObject({ tone: 'error', label: 'Repository closed, read-only' });
    repo.closed = false;
    repo.checkHeads();
    await repo.clock.advance(3_000);
    expect(a.view()).toMatchObject({ lock: null, unsafe: false, changed: true });
  });

  it('opens a closed repository for reading, and for editing once it is reopened', async () => {
    const repo = new FakeRepo();
    repo.closed = true;
    const known = repo.open('ada');
    const surprised = repo.open('bob', { closed: false });
    await repo.clock.advance(3_000);
    expect(known.view()).toMatchObject({ lock: 'closed', status: { state: 'waiting' } });
    expect(surprised.view()).toMatchObject({ lock: 'closed', status: { state: 'waiting' } });
    repo.closed = false;
    repo.checkHeads();
    await repo.clock.advance(3_000);
    expect([known.view().lock, surprised.view().lock]).toEqual([null, null]);
  });

  it('keeps trying to open the file while offline', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('mine ');
    await repo.clock.advance(3_000);
    repo.offline = true;
    repo.commitElsewhere('theirs\n');
    a.session.getView().live!.checkStore();
    await repo.clock.advance(1_000);
    expect(a.view()).toMatchObject({ status: { state: 'offline' }, unsafe: true });
    repo.offline = false;
    await repo.clock.advance(6_000);
    expect(a.view()).toMatchObject({ lock: null, conflict: { yours: 'mine one\ntwo\n' } });
  });

  it('stores the last edits when destroyed, before the file is opened again', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    await repo.clock.advance(1_000);
    a.type('last ');
    const stored = a.session.destroy();
    const again = repo.open('ada', { after: stored });
    await repo.clock.advance(1_000);
    expect(await stored).toBe(true);
    expect(again.text()).toBe('last one\ntwo\n');
    await again.session.destroy();
    expect(repo.clock.pendingTimers).toBeLessThanOrEqual(1);
  });

  it('can be destroyed before it has opened', async () => {
    const repo = new FakeRepo();
    const a = repo.open('ada');
    expect(await a.session.destroy()).toBe(true);
    await repo.clock.advance(5_000);
    expect(a.stores).toHaveLength(0);
  });
});
