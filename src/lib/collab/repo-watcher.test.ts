import { expect, it, vi } from 'vitest';
import { ManualClock, flushMicrotasks } from './clock';
import { type RepoHead, RepoWatcher, type RepoWatcherOptions, loadRepoHead, parseCommitNotice } from './repo-watcher';

const PROJECT = 'AAAAAAAA-2222-3333-4444-555555555555';
const NOTICE = {
  commitId: 'c2', seq: 2, committer: { id: 'u', name: 'ada' }, paths: ['a.ts'], drafts: [{ path: 'a.ts', generation: 1 }],
};

function setup(loadHead = vi.fn(async (): Promise<RepoHead> => ({ commitId: 'c1', closed: false }))) {
  const clock = new ManualClock();
  const page = new EventTarget();
  const leave = vi.fn();
  let room!: Parameters<RepoWatcherOptions['join']>[0];
  const join: RepoWatcherOptions['join'] = (handlers) => ((room = handlers), { leave });
  const watcher = new RepoWatcher({ join, loadHead, clock, page });
  const commits = vi.fn();
  const heads = vi.fn();
  watcher.onCommit(commits);
  watcher.onHead(heads);
  return { clock, page, room, leave, watcher, loadHead, commits, heads };
}

it('passes on announcements', () => {
  const { room, commits } = setup();
  room.onCommit(NOTICE);
  room.onCommit({ something: 'else' });
  expect(commits.mock.calls).toEqual([[NOTICE]]);
});

it('looks for missed commits after connecting, on focus and every minute, but not too often', async () => {
  const { room, leave, clock, page, loadHead, heads, watcher } = setup();
  await clock.advance(10);
  room.onConnected();
  await clock.advance(10);
  expect(heads).toHaveBeenCalledWith({ commitId: 'c1', closed: false });

  for (let i = 0; i < 5; i++) page.dispatchEvent(new Event('focus'));
  expect(loadHead).toHaveBeenCalledTimes(1);
  await clock.advance(2_100);
  expect(loadHead).toHaveBeenCalledTimes(2);
  await clock.advance(60_000);
  expect(loadHead).toHaveBeenCalledTimes(3);

  watcher.close();
  expect(leave).toHaveBeenCalledOnce();
  page.dispatchEvent(new Event('online'));
  await clock.advance(200_000);
  expect(loadHead).toHaveBeenCalledTimes(3);
});

it('stays quiet when the look-up fails', async () => {
  const { clock, watcher, heads } = setup(vi.fn().mockRejectedValue(new Error('offline')));
  watcher.check();
  await clock.advance(100);
  await flushMicrotasks();
  expect(heads).not.toHaveBeenCalled();
});

it('reads announcements with care', () => {
  expect(parseCommitNotice(null)).toBeNull();
  expect(parseCommitNotice({ ...NOTICE, seq: 'x' })).toBeNull();
  expect(parseCommitNotice({ ...NOTICE, truncated: true })?.paths).toBeNull();
  expect(parseCommitNotice({ commitId: 'c', seq: 1 })).toEqual({
    commitId: 'c', seq: 1, committer: { id: '', name: null }, paths: null, drafts: [],
  });
});

it('tells a missing repository from a failed look-up', async () => {
  const client = (result: unknown) => {
    const query: any = { select: () => query, eq: () => query, maybeSingle: async () => result };
    return { from: () => query } as any;
  };
  expect(await loadRepoHead(client({ data: null, error: null }), PROJECT)).toBeNull();
  expect(await loadRepoHead(client({ data: { head_commit_id: 'c', closed: null }, error: null }), PROJECT)).toEqual({
    commitId: 'c', closed: false,
  });
  await expect(loadRepoHead(client({ data: null, error: { message: 'no' } }), PROJECT)).rejects.toThrow('no');
});
