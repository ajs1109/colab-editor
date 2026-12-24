import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommitError, commitChanges, type RepoChange } from './repo-client';

const changes: RepoChange[] = [{ action: 'delete', path: 'a' }];

function answer(status: number, body: unknown) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  );
  vi.stubGlobal('fetch', fetch);
  return () => ({ url: fetch.mock.calls[0][0], body: JSON.parse(fetch.mock.calls[0][1].body as string) });
}

afterEach(() => vi.unstubAllGlobals());

describe('commitChanges', () => {
  it('works without options', async () => {
    const sent = answer(200, { commitId: 'c1' });
    expect(await commitChanges('ada', 'my repo', 'm', changes)).toBe('c1');
    expect(sent()).toEqual({ url: '/api/repo/ada/my%20repo/commits', body: { message: 'm', changes } });
  });

  it('sends the base, the live drafts and force', async () => {
    const sent = answer(200, { commitId: 'c1' });
    const options = { baseCommitId: 'c0', docs: [{ path: 'a', generation: 1, seq: 2 }], force: true };
    await commitChanges('ada', 'repo', 'm', changes, options);
    expect(sent().body).toEqual({ message: 'm', changes, ...options });
  });

  it('throws a CommitError with what the server said', async () => {
    answer(409, { error: 'Live edits', code: 'live_edits', paths: ['a'] });
    const error = await commitChanges('ada', 'repo', 'm', changes).catch((e) => e);
    expect(error).toBeInstanceOf(CommitError);
    expect(error).toMatchObject({ message: 'Live edits', status: 409, code: 'live_edits', paths: ['a'] });
  });

  it.each([['a page', '<html>'], ['null', 'null'], ['no message', {}]])('copes with an answer that is %s', async (_label, body) => {
    answer(502, body);
    await expect(commitChanges('ada', 'repo', 'm', changes)).rejects.toMatchObject({
      message: 'Failed to save changes', status: 502, code: undefined, paths: [],
    });
  });
});
