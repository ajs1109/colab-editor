// Access checks and queries of the modules in src/server.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, type FakeDb } from '@/test/fake-supabase';
import { createClient } from '@/utils/supabase/server';
import { openRepo, orNotFound, withUsername } from './access';
import { getCommit, getCommits } from './commits';
import { getMyProjects, getProject, getProjectsOf, listFiles } from './projects';
import { getMyProfile, getPublicProfile, getUsername } from './users';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));
let requestPath: string | null = null;
vi.mock('next/headers', () => ({
  headers: async () => new Headers(requestPath ? { 'x-request-path': requestPath } : {}),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('404');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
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
/** What the database function current_username knows. */
let oldNames: Record<string, string>;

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
  const rpc = async (name: string, args: any) =>
    name === 'current_username'
      ? { data: oldNames[args.p_old_name.toLowerCase()] ?? null, error: null }
      : { data: null, error: { message: `unexpected rpc ${name}` } };
  vi.mocked(createClient).mockResolvedValue({ from, auth, rpc } as any);
}

beforeEach(() => {
  oldNames = { lovelace: 'ada' };
  requestPath = null;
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

describe('old usernames in repository addresses', () => {
  const visit = (path: string) => {
    requestPath = path;
    const [, username, repo] = path.split(/[/?]/);
    return orNotFound(openRepo(username, repo));
  };

  it('leads to the same page under the present name', async () => {
    await expect(visit('/lovelace/open')).rejects.toThrow('redirect /ada/open');
    await expect(visit('/Lovelace/open/edit/src/a%20b.ts?x=1&y=%2F')).rejects.toThrow(
      'redirect /ada/open/edit/src/a%20b.ts?x=1&y=%2F'
    );
  });

  it('says nothing about whether the repository exists', async () => {
    await expect(visit('/lovelace/private')).rejects.toThrow('redirect /ada/private');
    await expect(visit('/lovelace/missing')).rejects.toThrow('redirect /ada/missing');
  });

  it('is a plain 404 for other names, and without a path', async () => {
    await expect(visit('/ada/missing')).rejects.toThrow('404');
    await expect(visit('/nobody/open')).rejects.toThrow('404');
    requestPath = null;
    await expect(orNotFound(openRepo('lovelace', 'open'))).rejects.toThrow('404');
  });

  it('never leaves the site', () => {
    expect(withUsername('//evil.example/x', 'ada')).toBe('/ada/evil.example/x');
    expect(withUsername('/old', 'ada')).toBe('/ada');
    expect(withUsername('/old?next=//x', '/evil.example')).toBe('/%2Fevil.example?next=//x');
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

  it('lists owned and shared projects once, with the owner and my role', async () => {
    const dates = { created_at: '2026-01-01T00:00:00+00:00' };
    db.projects = [
      { ...dates, id: 'mine', name: 'mine', created_by: OWNER, description: null, closed: null },
      { ...dates, id: 'fresh', name: 'fresh', created_by: OWNER, updated_at: '2026-01-02T00:00:00+00:00' },
    ];
    const shared = {
      ...dates, id: 's', name: 's', created_by: OTHER, is_public: true, closed: true,
      head: { committed_at: '2026-01-03T00:00:00+00:00' },
    };
    const row = { user_id: OWNER, invitationStatus: 'accepted', role: 'write' };
    db.project_members.push(
      { ...row, role: 'admin', project: db.projects[0] },
      { ...row, project: shared },
      { ...row, project: null },
      { ...row, project: { ...shared, id: 'pending' }, invitationStatus: 'invited' }
    );
    signIn(OWNER);
    const projects = await getMyProjects();
    expect(projects.map((p) => [p.id, p.owner.name, p.role])).toEqual([
      ['s', 'bob', 'write'],
      ['fresh', 'ada', 'owner'],
      ['mine', 'ada', 'owner'],
    ]);
    expect(projects[0]).toMatchObject({ is_public: true, closed: true, active_at: shared.head.committed_at });
    expect(projects[2]).toMatchObject({ is_public: false, closed: false, description: '' });
  });
});

describe('public profiles', () => {
  it('tells your own profile from others', async () => {
    signIn(OWNER);
    expect(await getPublicProfile('ada')).toMatchObject({ status: 'found', isOwnProfile: true });
    expect(await getPublicProfile('BOB')).toMatchObject({ status: 'found', isOwnProfile: false });
  });

  it('knows old names', async () => {
    expect(await getPublicProfile('lovelace')).toEqual({ status: 'renamed', username: 'ada' });
    expect(await getPublicProfile('nobody')).toEqual({ status: 'missing' });
  });

  it('finds the username for an id, if there is one', async () => {
    db.users.push({ id: uuid(3), name: null });
    expect(await getUsername(OTHER)).toBe('bob');
    expect(await getUsername(uuid(3))).toBeNull();
    expect(await getUsername(uuid(4))).toBeNull();
    expect(await getUsername('x')).toBeNull();
  });

  it("lists that user's projects only", async () => {
    db.projects.push({ id: 'b', name: 'b', created_by: OTHER });
    expect((await getProjectsOf({ id: OTHER, name: 'bob' })).map((p) => p.id)).toEqual(['b']);
  });
});

it('never asks for columns the database refuses', async () => {
  signIn(OWNER);
  const repo = await openRepo('ada', 'open');
  await Promise.all([
    getProject(repo), getCommits(repo), getCommit(repo, C2), getMyProfile(), getMyProjects(), getPublicProfile('bob'),
    getUsername(OTHER), getProjectsOf({ id: OTHER, name: 'bob' }),
  ]);
  expect(selects.length).toBeGreaterThan(10);
  for (const { columns } of selects) expect(columns).not.toMatch(/\*|email/);
});
