// Access checks and queries of the modules in src/server.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, type FakeDb } from '@/test/fake-supabase';
import { createClient } from '@/utils/supabase/server';
import { openRepo } from './access';
import { getCommit, getCommits } from './commits';
import { getMyProjects, getProject, listFiles } from './projects';
import { getMyProfile, getPublicProfile } from './users';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/utils/supabase/repo-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/supabase/repo-files')>()),
  getFilesAtCommit: vi.fn(async () => [
    { id: 'f1', path: 'a.ts', name: 'a.ts', type: 'file', is_directory: false, content: 'secret' },
  ]),
}));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = uuid(1);
const OTHER = uuid(2);
const C1 = uuid(11);
const C2 = uuid(12);
const ELSEWHERE = uuid(13);

let db: FakeDb;
let selects: { table: string; columns: string }[];

function signIn(userId: string | null) {
  selects = [];
  const { client } = createFakeSupabase({ tables: db });
  const from = (table: string) => {
    const builder: any = client.from(table);
    const select = builder.select;
    builder.select = (columns = '*', ...rest: unknown[]) => {
      selects.push({ table, columns });
      return select(columns, ...rest);
    };
    return builder;
  };
  const user = userId && { id: userId, email: `${userId}@example.com` };
  const auth = { getUser: async () => ({ data: { user }, error: null }) };
  vi.mocked(createClient).mockResolvedValue({ from, auth } as any);
}

beforeEach(() => {
  const user = { id: OWNER, name: 'ada', avatar: null };
  db = {
    users: [user, { id: OTHER, name: 'bob', avatar: null }],
    projects: [
      { id: 'open', name: 'open', created_by: OWNER, is_public: true, description: null },
      { id: 'closed', name: 'private', created_by: OWNER, is_public: false },
    ],
    project_members: [],
    commits: [
      // committed_at contradicts seq on purpose.
      { id: C1, seq: 1, project_id: 'open', message: 'first', committed_at: '2030-01-01', committer: user },
      { id: C2, seq: 2, project_id: 'open', message: 'second', committed_at: '2020-01-01', committer: null, parent_commit_id: C1 },
      { id: ELSEWHERE, seq: 1, project_id: 'closed', message: 'hidden', committed_at: '2020-01-01', committer: user },
    ],
    file_changes: [
      { id: 'x', commit_id: C2, change_type: 'renamed', old_path: 'r', new_path: 'z', old_blob_sha: 's0', new_blob_sha: 's0' },
      { id: 'y', commit_id: C2, change_type: 'modified', old_path: 'b', new_path: 'b', old_blob_sha: 's1', new_blob_sha: 's2' },
      { id: 'w', commit_id: C2, change_type: 'added', old_path: null, new_path: 'a', old_blob_sha: null, new_blob_sha: 's2' },
    ],
    blobs: [
      { project_id: 'open', sha256: 's0', content: 'same' },
      { project_id: 'open', sha256: 's1', content: 'old' },
      { project_id: 'open', sha256: 's2', content: 'new' },
    ],
  };
  signIn(null);
});

const notFound = { status: 404, message: 'Repository not found' };

describe('openRepo', () => {
  it('opens a public repository for anyone, read-only', async () => {
    const { access } = await openRepo('ada', 'open');
    expect(access).toMatchObject({ userId: null, permissions: { read: true, write: false, admin: false } });
  });

  it('hides a private repository like a missing one', async () => {
    await expect(openRepo('ada', 'private')).rejects.toMatchObject(notFound);
    await expect(openRepo('ada', 'missing')).rejects.toMatchObject(notFound);
    signIn(OTHER);
    await expect(openRepo('ada', 'private')).rejects.toMatchObject(notFound);
  });

  it('opens it for the owner', async () => {
    signIn(OWNER);
    expect((await openRepo('ada', 'private')).access.permissions.admin).toBe(true);
  });

  it('only counts accepted invitations', async () => {
    const membership = { project_id: 'closed', user_id: OTHER, role: 'write', invitationStatus: 'invited' };
    db.project_members.push(membership);
    signIn(OTHER);
    await expect(openRepo('ada', 'private')).rejects.toMatchObject(notFound);

    membership.invitationStatus = 'accepted';
    expect((await openRepo('ada', 'private')).access.permissions).toEqual({ read: true, write: true, admin: false });
  });
});

describe('repository reads', () => {
  it('returns the project with its owner and accepted members', async () => {
    db.project_members.push(
      { project_id: 'open', role: 'write', invitationStatus: 'accepted', user: db.users[1] },
      { project_id: 'open', role: 'read', invitationStatus: 'invited', user: { id: 'c', name: 'cy' } },
      { project_id: 'open', role: 'read', invitationStatus: 'accepted', user: null }
    );
    const { repository } = await getProject(await openRepo('ada', 'open'));
    expect(repository).toMatchObject({ name: 'open', description: '', creator: { name: 'ada' } });
    expect(repository.members).toEqual([{ id: OTHER, name: 'bob', avatar: null, role: 'write' }]);
  });

  it('lists files without their contents', async () => {
    const files = await listFiles(await openRepo('ada', 'open'));
    expect(files[0].path).toBe('a.ts');
    expect(files[0]).not.toHaveProperty('content');
  });

  it('orders history by seq', async () => {
    const repo = await openRepo('ada', 'open');
    const { commits } = await getCommits(repo);
    expect(commits.map((c) => c.message)).toEqual(['second', 'first']);
    expect(commits[0].committer.name).toBe('Unknown'); // deleted account
    expect((await getCommits(repo, 2, 1)).commits.map((c) => c.message)).toEqual(['first']);
  });

  it('returns a commit with its changes, without contents', async () => {
    const { commit, changes } = await getCommit(await openRepo('ada', 'open'), C2);
    expect(commit.parent_commit).toMatchObject({ id: C1, message: 'first' });
    expect(changes.map((c) => [c.new_path, c.same_content])).toEqual([['a', false], ['b', false], ['z', true]]);
    expect(changes[1]).not.toHaveProperty('new_blob_sha');
    expect(selects.map((s) => s.table)).not.toContain('blobs');
  });

  it('does not return commits of another project, or for a malformed id', async () => {
    const repo = await openRepo('ada', 'open');
    const missing = { status: 404, message: 'Commit not found' };
    await expect(getCommit(repo, ELSEWHERE)).rejects.toMatchObject(missing);
    await expect(getCommit(repo, 'nope')).rejects.toMatchObject(missing);
  });
});

describe('reads for the signed-in user', () => {
  it('returns nothing when signed out', async () => {
    expect(await getMyProfile()).toBeNull();
    expect(await getMyProjects()).toEqual([]);
  });

  it('takes the email from the session', async () => {
    signIn(OWNER);
    expect(await getMyProfile()).toMatchObject({ name: 'ada', email: `${OWNER}@example.com` });
  });

  it('lists owned projects, then shared ones once', async () => {
    const shared = { id: 's', name: 's', created_by: OTHER, description: 'd' };
    const row = { user_id: OWNER, invitationStatus: 'accepted' };
    db.project_members.push(
      { ...row, project: db.projects[0] },
      { ...row, project: shared },
      { ...row, project: null },
      { ...row, project: { ...shared, id: 'pending' }, invitationStatus: 'invited' }
    );
    signIn(OWNER);
    expect((await getMyProjects()).map((p) => p.id)).toEqual(['open', 'closed', 's']);
  });
});

describe('getPublicProfile', () => {
  it('tells your own profile from others', async () => {
    signIn(OWNER);
    expect((await getPublicProfile(OWNER))?.isOwnProfile).toBe(true);
    expect((await getPublicProfile(OTHER))?.isOwnProfile).toBe(false);
  });

  it('has none for unknown users, malformed ids and accounts without a username', async () => {
    db.users.push({ id: uuid(3), name: null });
    expect(await getPublicProfile(uuid(3))).toBeNull();
    expect(await getPublicProfile(uuid(4))).toBeNull();
    expect(await getPublicProfile('x')).toBeNull();
  });
});

it('never asks for columns the database refuses', async () => {
  signIn(OWNER);
  const repo = await openRepo('ada', 'open');
  await Promise.all([
    getProject(repo), getCommits(repo), getCommit(repo, C2), getMyProfile(), getMyProjects(), getPublicProfile(OTHER),
  ]);
  expect(selects.length).toBeGreaterThan(10);
  for (const { columns } of selects) expect(columns).not.toMatch(/\*|email/);
});
