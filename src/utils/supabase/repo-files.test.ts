import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, type FakeSupabaseOptions } from '@/test/fake-supabase';
import {
  countLineChanges,
  createCommit,
  getBlobContents,
  getFileAtCommit,
  getFileAtLatestCommit,
  getFilesAtCommit,
  getRepoAccess,
  type RepoChange,
} from './repo-files';

const PROJECT = 'proj';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const file = (path: string, content?: string): RepoChange => ({ action: 'create', path, type: 'file', content });

// A project with one empty initial commit.
function setupRepo(options: FakeSupabaseOptions = {}) {
  const { client, db } = createFakeSupabase(options);
  db.projects = [{ id: PROJECT, head_commit_id: 'c0' }];
  db.commits = [{ id: 'c0', project_id: PROJECT, seq: 1 }];
  db.file_tree = [];
  db.file_changes = [];
  db.blobs = [];
  const realRpc = client.rpc as any;
  const rpc = vi.spyOn(client, 'rpc');
  const from = vi.spyOn(client, 'from');

  const commit = (changes: RepoChange[], baseCommitId?: string) =>
    createCommit(client, { projectId: PROJECT, message: 'm', changes, baseCommitId });
  const files = (commitId?: string) => getFilesAtCommit(client, PROJECT, commitId);
  const paths = async (commitId?: string) => (await files(commitId)).map((f) => `${f.type}:${f.path}`);
  const contentOf = async (path: string, commitId?: string) =>
    (await getFileAtCommit(client, PROJECT, path, commitId))?.content;
  const changesOf = (commitId: string) =>
    db.file_changes
      .filter((c) => c.commit_id === commitId)
      .map((c) => [c.change_type, c.old_path, c.new_path, c.additions, c.deletions]);
  const treeOf = (commitId: string) => db.file_tree.filter((r) => r.commit_id === commitId);
  const blobReads = () => from.mock.calls.filter(([table]) => table === 'blobs').length;

  return { client, db, rpc, realRpc, commit, files, paths, contentOf, changesOf, treeOf, blobReads };
}

describe('createCommit / getFilesAtCommit', () => {
  it('normalises paths and auto-creates parent folders', async () => {
    const repo = setupRepo();
    await repo.commit([file('/src/lib/app.ts', 'a\nb')]);
    expect(await repo.paths()).toEqual(['dir:src', 'dir:src/lib', 'file:src/lib/app.ts']);
  });

  it('lists files with their hash but without content', async () => {
    const repo = setupRepo();
    await repo.commit([file('app.ts', 'é')]);
    const [listed] = await repo.files();
    expect(listed).toMatchObject({ path: 'app.ts', blob_sha: sha('é'), size: 2, is_directory: false });
    expect(listed).not.toHaveProperty('content');
  });

  it('works on a project without any commit', async () => {
    const repo = setupRepo();
    repo.db.commits.length = 0;
    repo.db.projects[0].head_commit_id = null;
    expect(await repo.files()).toEqual([]);
    await repo.commit([file('a', '1')]);
    expect(await repo.paths()).toEqual(['file:a']);
  });

  it.each([1000, 300])('returns complete lists when responses are capped at %i rows', async (maxRows) => {
    const repo = setupRepo({ maxRows });
    repo.db.file_tree = Array.from({ length: 2000 }, (_, i) => ({
      id: `f${i}`, project_id: PROJECT, commit_id: 'c0', commit_seq: 1, path: `f${i}`, name: `f${i}`, type: 'file',
    }));
    const files = await repo.files();
    expect(new Set(files.map((f) => f.path)).size).toBe(2000);
    // Every page is read at the same commit, even if someone commits in between.
    expect(new Set(repo.rpc.mock.calls.map(([, args]: any) => args.p_commit_id))).toEqual(new Set(['c0']));
    await expect(repo.commit([file('f1999')])).rejects.toMatchObject({ status: 409 });
  });

  it('rejects creating a path that already exists', async () => {
    const repo = setupRepo();
    await repo.commit([file('/src/app.ts', 'a\nb')]);
    await expect(repo.commit([file('src/app.ts')])).rejects.toMatchObject({ status: 409 });
  });

  it('rejects putting something inside a file', async () => {
    const repo = setupRepo();
    await repo.commit([file('a', '1'), file('b', '1')]);
    await expect(repo.commit([file('a/x/y')])).rejects.toMatchObject({ status: 409, message: /"a" is a file/ });
    await expect(repo.commit([{ action: 'rename', path: 'b', newPath: 'a/b' }])).rejects.toMatchObject({ status: 409 });
  });

  it('records updates with both hashes and line counts, leaving older commits untouched', async () => {
    const repo = setupRepo();
    const c1 = await repo.commit([file('src/app.ts', 'a\nb')]);
    const c2 = await repo.commit([{ action: 'update', path: 'src/app.ts', content: 'a\nc\nd' }]);

    expect(await repo.contentOf('src/app.ts')).toBe('a\nc\nd');
    expect(await repo.contentOf('src/app.ts', c1)).toBe('a\nb');
    expect(repo.changesOf(c2)).toEqual([['modified', 'src/app.ts', 'src/app.ts', 2, 1]]);
    expect(repo.db.file_changes.at(-1)).toMatchObject({ old_blob_sha: sha('a\nb'), new_blob_sha: sha('a\nc\nd') });
    expect(repo.treeOf(c2).map((r) => r.path)).toEqual(['src/app.ts']);
  });

  it('renaming a folder moves its children without loading or sending contents', async () => {
    const repo = setupRepo();
    await repo.commit([file('src/app.ts', 'a'), file('src/lib/util.ts', 'x'), file('srcs', 'other')]);
    const c = await repo.commit([{ action: 'rename', path: 'src', newPath: 'app' }]);

    expect(await repo.paths()).toEqual(['dir:app', 'dir:app/lib', 'file:app/app.ts', 'file:app/lib/util.ts', 'file:srcs']);
    expect(await repo.contentOf('app/app.ts')).toBe('a');
    expect(repo.changesOf(c)).toEqual([
      ['renamed', 'src/app.ts', 'app/app.ts', 0, 0],
      ['renamed', 'src/lib/util.ts', 'app/lib/util.ts', 0, 0],
    ]);
    expect(repo.blobReads()).toBe(0);
    expect(JSON.stringify(repo.rpc.mock.lastCall)).not.toContain('"content"');
  });

  it('deleting a folder removes its children, and a deleted path can be re-created', async () => {
    const repo = setupRepo();
    const c1 = await repo.commit([file('app/app.ts', 'a'), file('app/lib/util.ts', 'x\ny')]);

    const c2 = await repo.commit([{ action: 'delete', path: 'app/lib' }]);
    expect(await repo.paths()).toEqual(['dir:app', 'file:app/app.ts']);
    expect(repo.changesOf(c2)).toEqual([['deleted', 'app/lib/util.ts', null, 0, 2]]);

    await repo.commit([{ action: 'create', path: 'app/lib', type: 'dir' }]);
    expect(await repo.paths()).toEqual(['dir:app', 'dir:app/lib', 'file:app/app.ts']);

    // Old commits are unaffected.
    expect(await repo.paths(c1)).toEqual(['dir:app', 'dir:app/lib', 'file:app/app.ts', 'file:app/lib/util.ts']);
  });

  describe('several changes to one path in a commit are stored as their net effect', () => {
    const run = async (changes: RepoChange[]) => {
      const repo = setupRepo();
      await repo.commit([file('a', '1\n2'), file('b', '3'), file('d/x', '4')]);
      const c = await repo.commit(changes);
      return { repo, changes: repo.changesOf(c), rows: repo.treeOf(c).map((r) => `${r.is_deleted ? '-' : '+'}${r.path}`) };
    };

    it('create, then update', async () => {
      const r = await run([file('n', 'x'), { action: 'update', path: 'n', content: 'x\ny' }]);
      expect(r).toMatchObject({ changes: [['added', null, 'n', 2, 0]], rows: ['+n'] });
    });

    it('create, then delete leaves no trace', async () => {
      const r = await run([file('n', 'x'), { action: 'delete', path: 'n' }, { action: 'delete', path: 'b' }]);
      expect(r).toMatchObject({ changes: [['deleted', 'b', null, 0, 1]], rows: ['-b'] });
    });

    it('rename, then edit', async () => {
      const r = await run([
        { action: 'rename', path: 'a', newPath: 'z' },
        { action: 'update', path: 'z', content: '1\n5\n6' },
      ]);
      expect(r).toMatchObject({ changes: [['renamed', 'a', 'z', 2, 1]], rows: ['+z', '-a'] });
      expect(await r.repo.contentOf('z')).toBe('1\n5\n6');
    });

    it('swapping two files', async () => {
      const r = await run([
        { action: 'rename', path: 'a', newPath: 'tmp' },
        { action: 'rename', path: 'b', newPath: 'a' },
        { action: 'rename', path: 'tmp', newPath: 'b' },
      ]);
      expect(r.changes.sort()).toEqual([['modified', 'a', 'a', 1, 2], ['modified', 'b', 'b', 2, 1]]);
      expect([await r.repo.contentOf('a'), await r.repo.contentOf('b')]).toEqual(['3', '1\n2']);
    });

    it('replacing a file by a folder, and a folder by a file', async () => {
      const r = await run([
        { action: 'delete', path: 'a' },
        file('a/in', 'q'),
        { action: 'delete', path: 'd' },
        file('d', 'w'),
      ]);
      expect(await r.repo.paths()).toEqual(['dir:a', 'file:a/in', 'file:b', 'file:d']);
      expect(r.changes.map((c) => c.slice(0, 3)).sort()).toEqual([
        ['added', null, 'a/in'], ['added', null, 'd'], ['deleted', 'a', null], ['deleted', 'd/x', null],
      ]);
    });
  });

  it('treats an old file without a blob as empty', async () => {
    const repo = setupRepo();
    repo.db.file_tree.push({
      id: 'old', project_id: PROJECT, commit_id: 'c0', commit_seq: 1, path: 'old', name: 'old', type: 'file', blob_sha: null,
    });
    expect(await repo.contentOf('old')).toBe('');
    await expect(repo.commit([{ action: 'update', path: 'old', content: '' }])).rejects.toThrow(/No changes/);
    const c = await repo.commit([{ action: 'rename', path: 'old', newPath: 'new' }]);
    expect(repo.changesOf(c)).toEqual([['renamed', 'old', 'new', 0, 0]]);
    expect(await repo.contentOf('new')).toBe('');
  });

  it.each<[string, RepoChange[]]>([
    ['same content', [{ action: 'update', path: 'a', content: '1' }]],
    ['renamed to itself', [{ action: 'rename', path: 'a', newPath: '/a' }]],
    ['deleted and re-created', [{ action: 'delete', path: 'a' }, file('a', '1')]],
    ['nothing', []],
  ])('rejects a commit without changes: %s', async (_label, changes) => {
    const repo = setupRepo();
    await repo.commit([file('a', '1')]);
    await expect(repo.commit(changes)).rejects.toMatchObject({ status: 400, message: /No changes/ });
    expect(repo.db.commits).toHaveLength(2);
  });

  it('rejects moving a folder into itself', async () => {
    const repo = setupRepo();
    await repo.commit([file('app/app.ts', 'a')]);
    await expect(repo.commit([{ action: 'rename', path: 'app', newPath: 'app/inner' }])).rejects.toThrow(/into itself/);
  });
});

describe('createCommit: base commit', () => {
  it('rejects a base that is no longer the latest commit', async () => {
    const repo = setupRepo();
    const c1 = await repo.commit([file('a', '1')]);
    const c2 = await repo.commit([{ action: 'update', path: 'a', content: '2' }], c1);
    await expect(repo.commit([{ action: 'update', path: 'a', content: '3' }], c1)).rejects.toMatchObject({ status: 409 });
    expect(repo.db.projects[0].head_commit_id).toBe(c2);
  });

  it('rejects a commit from elsewhere', async () => {
    const repo = setupRepo();
    await expect(repo.commit([file('a')], 'nope')).rejects.toMatchObject({ status: 404 });
  });

  it('gives a 409 when someone commits after the file list was read', async () => {
    const repo = setupRepo();
    const c1 = await repo.commit([file('a', '1')]);
    repo.rpc.mockImplementation(((name: string, args: any, opts: any) => {
      if (name === 'create_commit') {
        expect(args.p_parent_commit_id).toBe(c1);
        repo.db.commits.push({ id: 'other', project_id: PROJECT, seq: 3 });
        repo.db.projects[0].head_commit_id = 'other';
      }
      return repo.realRpc(name, args, opts);
    }) as any);
    await expect(repo.commit([file('b', '2')])).rejects.toMatchObject({ status: 409 });
    expect(repo.db.projects[0].head_commit_id).toBe('other');
  });
});

describe('createCommit: live drafts', () => {
  const setup = async () => {
    const repo = setupRepo();
    await repo.commit([file('a', '1')]);
    const commit = (extra: Partial<Parameters<typeof createCommit>[1]>) =>
      createCommit(repo.client, {
        projectId: PROJECT,
        message: 'm',
        changes: [{ action: 'update', path: 'a', content: '2' }],
        ...extra,
      });
    const sent = () => {
      const { p_docs, p_force } = repo.rpc.mock.calls.filter(([name]) => name === 'create_commit').at(-1)![1] as any;
      return { p_docs, p_force };
    };
    return { repo, commit, sent };
  };

  it('passes the saved drafts on, with their paths as stored', async () => {
    const { commit, sent } = await setup();
    await commit({ docs: [{ path: '/a', generation: 2, seq: 7, extra: 1 } as any], force: true });
    expect(sent()).toEqual({ p_docs: [{ path: 'a', generation: 2, seq: 7 }], p_force: true });
    await commit({ changes: [file('b')] });
    expect(sent()).toEqual({ p_docs: null, p_force: false });
  });

  it.each([
    ['stale parent commit', null, { code: 'stale_parent', paths: undefined }],
    ['file has unsaved live edits', '["a","b/c"]', { code: 'live_edits', paths: ['a', 'b/c'] }],
    ['stale generation', '["a"]', { code: 'stale_generation', paths: ['a'] }],
    ['stale generation', 'not json', { code: 'stale_generation', paths: [] }],
  ])('tells conflicts apart: %s (%s)', async (message, details, expected) => {
    const { repo, commit } = await setup();
    repo.rpc.mockImplementation(((name: string, args: any, opts: any) =>
      name === 'create_commit'
        ? Promise.resolve({ data: null, error: { code: 'PT409', message, details } })
        : repo.realRpc(name, args, opts)) as any);
    const error = await commit({}).catch((e) => e);
    expect({ status: error.status, code: error.code, paths: error.paths }).toEqual({ status: 409, ...expected });
  });

  it('gives other conflicts no code', async () => {
    const { commit } = await setup();
    await expect(commit({ changes: [file('a')] })).rejects.toMatchObject({ status: 409, code: undefined });
  });
});

describe('createCommit: limits', () => {
  const MB = 1_048_576;
  const segment = 'é'.repeat(127); // 254 bytes

  it.each<[string, string, boolean]>([
    ['1024 bytes', `${[segment, segment, segment, segment].join('/')}/abcd`, true],
    ['1025 bytes', `${[segment, segment, segment, segment].join('/')}/abcde`, false],
    ['a 255-byte segment', `${segment}x`, true],
    ['a 256-byte segment', `${segment}é`, false],
    ['a parent folder', 'a/../b', false],
    ['nothing', ' / ', false],
    ['a control character', 'a\nb', false],
    ['U+0085', 'a\u0085b', false],
    ['U+0000', 'a\0b', false],
    ['half a surrogate pair', 'a\ud83d', false],
    ['a backslash', 'a\\b', false],
    ['an emoji', '😀 ok', true],
  ])('path with %s', async (_label, path, ok) => {
    const repo = setupRepo();
    const result = repo.commit([file(path)]);
    if (ok) await expect(result).resolves.toEqual(expect.any(String));
    else await expect(result).rejects.toMatchObject({ status: 422, message: /Invalid path/ });
  });

  it('checks the new paths of a renamed folder', async () => {
    const repo = setupRepo();
    await repo.commit([file(`a/${segment}/${segment}/${segment}/x`)]);
    await expect(repo.commit([{ action: 'rename', path: 'a', newPath: `${segment}/a` }])).resolves.toBeTruthy();
    await expect(repo.commit([{ action: 'rename', path: `${segment}/a`, newPath: `${segment}/${segment}` }]))
      .rejects.toMatchObject({ status: 422 });
  });

  it('counts bytes, not characters, per file', async () => {
    const repo = setupRepo();
    await repo.commit([file('ok', 'é'.repeat(MB / 2))]);
    await expect(repo.commit([file('big', 'é'.repeat(MB / 2) + 'x')])).rejects.toMatchObject({ status: 413 });
  });

  it('allows 4 MB per commit', async () => {
    const repo = setupRepo();
    const four = ['a', 'b', 'c', 'd'].map((c) => file(c, c.repeat(MB)));
    await expect(repo.commit([...four, file('e', 'x')])).rejects.toMatchObject({ status: 413 });
    await expect(repo.commit(four)).resolves.toBeTruthy();
    // Moving existing files doesn't count.
    await expect(repo.commit([
      ...['a', 'b'].map((c): RepoChange => ({ action: 'rename', path: c, newPath: `z${c}` })),
      ...['1', '2', '3', '4'].map((c) => file(c, c.repeat(MB))),
    ])).resolves.toBeTruthy();
  });

  it('allows 500 rows, counting folders and both ends of a move', async () => {
    const repo = setupRepo();
    const many = (n: number) => Array.from({ length: n }, (_, i) => file(`d/f${i}`));
    await expect(repo.commit(many(500))).rejects.toMatchObject({ status: 413 });
    await repo.commit(many(499));
    await expect(repo.commit([{ action: 'rename', path: 'd', newPath: 'e' }])).rejects.toMatchObject({ status: 413 });
    await repo.commit([{ action: 'delete', path: 'd' }]);
    expect(await repo.files()).toEqual([]);
  });

  it.each([['U+0000', 'a\0b'], ['half a surrogate pair', 'a\udc00']])('rejects content with %s', async (_label, content) => {
    const repo = setupRepo();
    await expect(repo.commit([file('a', content)])).rejects.toMatchObject({ status: 422 });
    await expect(createCommit(repo.client, { projectId: PROJECT, message: content, changes: [file('a')] }))
      .rejects.toMatchObject({ status: 422 });
  });
});

describe('database errors', () => {
  const failing = (code: string) => {
    const result = { data: null, error: { code, message: 'details' }, count: null };
    const query: any = new Proxy(() => query, {
      get: (_t, key) => (key === 'then' ? (ok: any) => Promise.resolve(result).then(ok) : () => query),
    });
    return { from: () => query, rpc: () => query } as any;
  };

  it.each([
    ['PT404', 404, 'details'],
    ['PT422', 422, 'details'],
    ['42501', 500, 'Internal server error'],
    ['XXPT404', 500, 'Internal server error'],
  ])('%s becomes %i', async (code, status, message) => {
    const client = failing(code);
    await expect(getFilesAtCommit(client, PROJECT, 'c')).rejects.toMatchObject({ status, message });
    await expect(getFileAtCommit(client, PROJECT, 'a')).rejects.toMatchObject({ status, message });
    await expect(getBlobContents(client, PROJECT, ['x'])).rejects.toMatchObject({ status, message });
    await expect(getRepoAccess(client, 'u', 'r')).rejects.toMatchObject({ status, message });
  });
});

describe('getFileAtCommit', () => {
  it('returns one file with content, and null for folders and missing files', async () => {
    const repo = setupRepo();
    const c1 = await repo.commit([file('d/a.ts', 'hi')]);
    await repo.commit([{ action: 'delete', path: 'd/a.ts' }]);
    expect(await getFileAtCommit(repo.client, PROJECT, '/d/a.ts', c1)).toMatchObject({ path: 'd/a.ts', content: 'hi' });
    expect(await getFileAtLatestCommit(repo.client, PROJECT, 'd/a.ts')).toBeNull();
    expect(await getFileAtLatestCommit(repo.client, PROJECT, 'd')).toBeNull();
  });
});

describe('getRepoAccess', () => {
  it('ignores the case of the username', async () => {
    const { client } = createFakeSupabase({
      tables: {
        users: [{ id: 'u1', name: 'ada' }],
        projects: [{ id: PROJECT, created_by: 'u1', name: 'Repo', is_public: false }],
      },
    });
    (client as any).auth = { getUser: async () => ({ data: { user: { id: 'u1' } } }) };
    expect(await getRepoAccess(client, 'Ada', 'Repo')).toMatchObject({ projectId: PROJECT, permissions: { admin: true } });
    await expect(getRepoAccess(client, 'bob', 'Repo')).rejects.toMatchObject({ status: 404 });
  });

  it('ignores the case of the repository name, and takes no wildcards', async () => {
    const { client } = createFakeSupabase({
      tables: {
        users: [{ id: 'u1', name: 'ada' }],
        projects: [
          { id: 'other', created_by: 'u1', name: 'MyXrepo', is_public: true },
          { id: PROJECT, created_by: 'u1', name: 'My_Repo', is_public: true },
        ],
      },
    });
    (client as any).auth = { getUser: async () => ({ data: { user: null } }) };
    expect(await getRepoAccess(client, 'ada', 'my_repo')).toMatchObject({ projectId: PROJECT, name: 'My_Repo' });
    for (const name of ['my%', 'my*', '*', '%', 'my_rep_', '\\', '']) {
      await expect(getRepoAccess(client, 'ada', name)).rejects.toMatchObject({ status: 404 });
    }
  });
});

describe('countLineChanges', () => {
  it('counts additions from empty content', () => {
    expect(countLineChanges('', 'a\nb')).toEqual({ additions: 2, deletions: 0 });
  });

  it('counts changed lines as a multiset difference', () => {
    expect(countLineChanges('a\nb', 'a\nc\nd')).toEqual({ additions: 2, deletions: 1 });
  });
});
