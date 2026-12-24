import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase } from '@/test/fake-supabase';
import { getBlobContents, getFilesAtCommit } from '@/utils/supabase/repo-files';
import { createClient } from '@/utils/supabase/server';
import { GET } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/utils/supabase/repo-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/supabase/repo-files')>()),
  getFilesAtCommit: vi.fn(),
  getBlobContents: vi.fn(),
}));

const HEAD = '00000000-0000-4000-8000-000000000001';
const OLDER = '00000000-0000-4000-8000-000000000002';
const file = (path: string, size = 2) => ({
  id: path, path, name: path, type: 'file' as const, size, blob_sha: `sha-${path}`, is_directory: false,
});

function signIn(userId: string | null) {
  const project = { created_by: 'u1', head_commit_id: HEAD };
  const { client } = createFakeSupabase({
    tables: {
      users: [{ id: 'u1', name: 'ada' }],
      projects: [
        { ...project, id: 'p1', name: 'Open', is_public: true },
        { ...project, id: 'p2', name: 'private', is_public: false },
        { ...project, id: 'p3', name: 'new', is_public: true, head_commit_id: null },
      ],
      project_members: [{ project_id: 'p2', user_id: 'u3', role: 'read', invitationStatus: 'invited' }],
      commits: [HEAD, OLDER].flatMap((id, i) =>
        ['p1', 'p2'].map((project_id) => ({ id, project_id, seq: 2 - i, message: 'm', committed_at: '2026-12-24T10:00:00Z' }))
      ),
    },
  });
  const auth = {
    getUser: async () => ({ data: { user: userId && { id: userId } }, error: null }),
    getSession: async () => ({ data: { session: userId && { access_token: 'token' } }, error: null }),
  };
  vi.mocked(createClient).mockResolvedValue({ from: client.from, auth } as any);
}

const get = (repo: string, query = '') =>
  GET(new Request(`http://localhost/api/repo/ada/${repo}/zip${query}`), {
    params: Promise.resolve({ username: 'ada', repo }),
  });

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:1');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  vi.mocked(getFilesAtCommit).mockReset().mockResolvedValue([file('a.txt')]);
  vi.mocked(getBlobContents).mockReset().mockResolvedValue(new Map([['sha-a.txt', 'hi']]));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  signIn(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('GET /api/repo/[username]/[repo]/zip', () => {
  it.each([
    ['', HEAD, 'Open-0000000'],
    [`?commit=${OLDER}`, OLDER, 'Open-0000000'],
  ])('downloads a public repository%s for anyone', async (query, commit, name) => {
    const res = await get('open', query);
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${name}.zip"; filename*=UTF-8''${name}.zip`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(strFromU8(entries[`${name}/a.txt`])).toBe('hi');
    expect(vi.mocked(getFilesAtCommit).mock.calls[0].slice(1)).toEqual(['p1', commit]);
  });

  it.each([
    ['anonymous', null],
    ['a stranger', 'u2'],
    ['someone who has not accepted an invitation', 'u3'],
  ])('answers 404 for a private repository to %s, without reading files', async (_label, userId) => {
    signIn(userId);
    for (const query of ['', '?check=1', `?commit=${HEAD}`, '?commit=nope']) {
      const res = await get('private', query);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Repository not found' });
    }
    expect(getFilesAtCommit).not.toHaveBeenCalled();
  });

  it('serves a private repository to its owner', async () => {
    signIn('u1');
    expect((await get('private')).status).toBe(200);
  });

  it('answers 404 for unknown commits and before the first one', async () => {
    for (const commit of ['nope', '00000000-0000-4000-8000-000000000009']) {
      expect((await get('open', `?commit=${commit}`)).status).toBe(404);
    }
    expect(await (await get('new')).json()).toEqual({ error: 'This repository has no files yet' });
  });

  it('only checks when asked to', async () => {
    const res = await get('open', '?check=1');
    expect(await res.json()).toEqual({ ok: true });
    expect(getBlobContents).not.toHaveBeenCalled();
  });

  it('refuses too much before sending anything', async () => {
    vi.mocked(getFilesAtCommit).mockResolvedValue(Array.from({ length: 101 }, (_, i) => file(`${i}`, 1024 * 1024)));
    let res = await get('open');
    expect(res.status).toBe(413);
    expect((await res.json()).error).toContain('101 MB of files. At most 100 MB');

    vi.mocked(getFilesAtCommit).mockResolvedValue(Array.from({ length: 20_001 }, (_, i) => file(`${i}`)));
    res = await get('open');
    expect(res.status).toBe(413);
    expect((await res.json()).error).toContain('20,001 files and folders. At most 20,000');
    expect(getBlobContents).not.toHaveBeenCalled();
  });
});
