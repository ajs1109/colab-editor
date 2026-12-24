// The committer filter and the commit lookups that server.test.ts doesn't cover.
import { beforeEach, describe, expect, it } from 'vitest';
import { createFakeSupabase } from '@/test/fake-supabase';
import type { OpenRepo } from './access';
import { getCommit, getCommits, getCommitSummary } from './commits';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let repo: OpenRepo;

beforeEach(() => {
  const commit = (seq: number, project_id: string, committer_id: string) => ({
    id: uuid(seq + (project_id === 'p' ? 0 : 100)), seq, project_id, committer_id, message: `m${seq}`,
  });
  const { client } = createFakeSupabase({
    tables: {
      users: [{ id: 'u1', name: 'ada' }, { id: 'u2', name: 'bob' }, { id: 'u3', name: 'cy' }],
      commits: [commit(1, 'p', 'u1'), commit(2, 'p', 'u2'), commit(3, 'p', 'u1'), commit(1, 'other', 'u1')],
      file_changes: [
        { id: 'x', commit_id: uuid(2), change_type: 'added', old_path: null, new_path: 'a', new_blob_sha: 's', file: { size: 7 } },
        { id: 'y', commit_id: uuid(2), change_type: 'deleted', old_path: 'B', new_path: null, old_blob_sha: 's', additions: null, file: null },
      ],
    },
  });
  repo = { supabase: client, access: { projectId: 'p' } } as unknown as OpenRepo;
});

const messages = async (...args: [page?: number, limit?: number, committer?: string]) =>
  (await getCommits(repo, ...args)).commits.map((c) => c.message);

describe('getCommits', () => {
  it('filters by committer in the query, before paging', async () => {
    expect(await messages()).toEqual(['m3', 'm2', 'm1']);
    expect(await messages(1, 20, 'Ada')).toEqual(['m3', 'm1']);
    expect(await messages(2, 1, 'ada')).toEqual(['m1']);
  });

  it('finds nothing for people without commits here and unknown names', async () => {
    expect(await messages(1, 20, 'cy')).toEqual([]);
    expect(await getCommits(repo, 3, 20, 'nobody')).toEqual({ commits: [], total: 0, page: 3, limit: 20 });
  });
});

describe('getCommit', () => {
  it('describes each change, with the commit before as parent', async () => {
    const { commit, changes } = await getCommit(repo, uuid(2));
    expect(commit.parent_commit?.id).toBe(uuid(1));
    expect(changes).toMatchObject([
      { new_path: 'a', additions: 0, same_content: false, size: 7 },
      { old_path: 'B', additions: 0, same_content: false, size: 0 },
    ]);
  });

  it('has no parent for the first commit', async () => {
    expect((await getCommit(repo, uuid(1))).commit.parent_commit).toBeNull();
  });
});

it('only finds commits of this repository', async () => {
  expect((await getCommitSummary(repo, uuid(3))).seq).toBe(3);
  await expect(getCommitSummary(repo, uuid(101))).rejects.toMatchObject({ status: 404 });
  await expect(getCommitSummary(repo, 'main')).rejects.toMatchObject({ status: 404 });
});
