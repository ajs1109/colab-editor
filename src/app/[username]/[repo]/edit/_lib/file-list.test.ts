import { describe, expect, it, vi } from 'vitest';
import type { Draft } from '@/components/repo/activity';
import type { CommitNotice, RepoHead } from '@/lib/collab';
import { ManualClock } from '@/lib/collab/clock';
import { type CommitStep, FileList } from './file-list';
import type { TreeEntry } from './tree';

const ADA = { id: 'ada', name: 'ada', avatar: null };
const file = (path: string, isDeleted = false) => ({ path, type: 'file' as const, isDeleted });

/** A repository whose commits are c1, c2, … */
function setup() {
  const clock = new ManualClock();
  const steps: CommitStep['touched'][] = [[file('a'), file('b')]];
  let drafts: Draft[] = [];
  let isOffline = false;
  let announce: (notice: CommitNotice) => void = () => {};
  let look: (head: RepoHead) => void = () => {};
  const later = async <T>(value: () => T): Promise<T> => {
    await new Promise<void>((resolve) => void clock.setTimeout(resolve, 10));
    if (isOffline) throw new Error('offline');
    return value();
  };
  const loadEntries = vi.fn((id: string) =>
    later(() => {
      const all = new Map<string, TreeEntry>();
      steps.slice(0, Number(id.slice(1))).flat().forEach(({ path, type, isDeleted }) => {
        if (isDeleted) all.delete(path);
        else all.set(path, { path, type });
      });
      return Array.from(all.values());
    })
  );
  const list = new FileList({
    commitId: 'c1',
    clock,
    feed: {
      onCommit: (callback) => ((announce = callback), () => {}),
      onHead: (callback) => ((look = callback), () => {}),
      check: () => {},
    },
    loadStep: (id) =>
      later(() => {
        const seq = Number(id.slice(1));
        return { seq, parentId: seq > 1 ? `c${seq - 1}` : null, touched: steps[seq - 1] };
      }),
    loadEntries,
    loadDrafts: () => later(() => drafts),
  });
  return {
    clock,
    list,
    loadEntries,
    paths: () => list.getView().entries?.map(({ path }) => path).sort().join(' '),
    commit: (...touched: CommitStep['touched']) => `c${steps.push(touched)}`,
    announce: (commitId: string) => announce({ commitId } as CommitNotice),
    look: (commitId: string, closed = false) => look({ commitId, closed }),
    setOffline: (value: boolean) => (isOffline = value),
    setDrafts: (...paths: string[]) => (drafts = paths.map((path) => ({ path, editors: [ADA] }))),
  };
}

describe('the list of files', () => {
  it('loads the whole list once and then only what commits changed', async () => {
    const repo = setup();
    expect(repo.list.getView().entries).toBeNull();
    await repo.clock.advance(100);
    expect(repo.paths()).toBe('a b');
    repo.announce(repo.commit(file('a', true), file('c')));
    await repo.clock.advance(100);
    expect(repo.paths()).toBe('b c');
    expect(repo.list.getView().commitId).toBe('c2');
    expect(repo.loadEntries).toHaveBeenCalledTimes(1);
  });

  it('keeps the same array if a commit only changed texts', async () => {
    const repo = setup();
    await repo.clock.advance(100);
    const { entries } = repo.list.getView();
    repo.announce(repo.commit(file('a')));
    await repo.clock.advance(100);
    expect(repo.list.getView()).toMatchObject({ commitId: 'c2' });
    expect(repo.list.getView().entries).toBe(entries);
  });

  it('applies several commits at once in their order', async () => {
    const repo = setup();
    await repo.clock.advance(100);
    const [second, third] = [repo.commit(file('c')), repo.commit(file('c', true), file('d'))];
    repo.announce(third);
    repo.announce(second);
    await repo.clock.advance(100);
    expect(repo.paths()).toBe('a b d');
    expect(repo.list.getView().commitId).toBe('c3');
  });

  it('starts over after a commit that it did not hear of', async () => {
    const repo = setup();
    await repo.clock.advance(100);
    repo.commit(file('missed'));
    repo.look(repo.commit(file('c')));
    await repo.clock.advance(100);
    expect(repo.paths()).toBe('a b c missed');
    expect(repo.loadEntries).toHaveBeenCalledTimes(2);
  });

  it('never goes back to an older commit', async () => {
    const repo = setup();
    await repo.clock.advance(100);
    const newest = repo.commit(file('c'));
    repo.announce(newest);
    repo.look('c1'); // asked before the commit, answered after it
    await repo.clock.advance(100);
    repo.look('c1');
    await repo.clock.advance(100);
    expect(repo.list.getView().commitId).toBe(newest);
    expect(repo.paths()).toBe('a b c');
  });

  it('says that it could not load, and recovers', async () => {
    const repo = setup();
    repo.setOffline(true);
    await repo.clock.advance(100);
    expect(repo.list.getView()).toMatchObject({ entries: null, failed: true });
    repo.setOffline(false);
    repo.list.retry();
    expect(repo.list.getView().failed).toBe(false);
    await repo.clock.advance(100);
    expect(repo.paths()).toBe('a b');

    // Later failures leave the list alone; the next look at the repository catches up.
    repo.setOffline(true);
    const second = repo.commit(file('c'));
    repo.announce(second);
    await repo.clock.advance(100);
    expect(repo.list.getView()).toMatchObject({ commitId: 'c1', failed: false });
    repo.setOffline(false);
    repo.look(second);
    await repo.clock.advance(100);
    expect(repo.paths()).toBe('a b c');
  });

  it('can be waited for', async () => {
    const repo = setup();
    await repo.clock.advance(100);
    const done = repo.list.follow(repo.commit(file('c'))).then(repo.paths);
    await repo.clock.advance(100);
    expect(await done).toBe('a b c');
  });
});

it('looks for drafts now and then, and tells only of changes', async () => {
  const repo = setup();
  await repo.clock.advance(100);
  const onChange = vi.fn();
  repo.list.subscribe(onChange);
  await repo.clock.advance(60_000);
  expect(onChange).not.toHaveBeenCalled();
  repo.setDrafts('a');
  await repo.clock.advance(20_100);
  expect(repo.list.getView().drafts.map(({ path }) => path)).toEqual(['a']);
  expect(onChange).toHaveBeenCalledTimes(1);
  repo.list.noteDraft({ path: 'b', editors: [] });
  expect(repo.list.getView().drafts.map(({ path }) => path)).toEqual(['a', 'b']);
});

it('leaves nothing running when closed', async () => {
  const repo = setup();
  repo.list.close();
  await repo.clock.advance(100);
  expect(repo.clock.pendingTimers).toBe(0);
  expect(repo.list.getView().entries).toBeNull();
});
