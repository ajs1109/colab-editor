import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase } from '@/test/fake-supabase';
import { getFilesAtCommit } from '@/utils/supabase/repo-files';
import { createClient } from '@/utils/supabase/server';
import { GET } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/utils/supabase/repo-files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/supabase/repo-files')>()),
  getFilesAtCommit: vi.fn(),
}));

const COMMIT = '00000000-0000-4000-8000-000000000001';
const row = { id: 'f', path: 'src/a.ts', name: 'a.ts', type: 'file', size: 2, extension: 'ts', blob_sha: 's', content: 'hi' };
const rpc = vi.fn();

function signIn(userId: string | null) {
  const { client } = createFakeSupabase({
    tables: {
      users: [{ id: 'u1', name: 'ada' }],
      projects: [
        { id: 'p1', name: 'open', created_by: 'u1', is_public: true },
        { id: 'p2', name: 'private', created_by: 'u1', is_public: false },
      ],
      project_members: [{ project_id: 'p2', user_id: 'u3', role: 'read', invitationStatus: 'invited' }],
    },
  });
  const auth = { getUser: async () => ({ data: { user: userId && { id: userId } }, error: null }) };
  vi.mocked(createClient).mockResolvedValue({ from: client.from, rpc, auth } as any);
}

async function get(repo: string, query: string) {
  const res = await GET(new Request(`http://localhost/api/repo/ada/${repo}/files${query}`), {
    params: Promise.resolve({ username: 'ada', repo }),
  });
  return { status: res.status, json: await res.json(), cache: res.headers.get('cache-control') };
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: [row], error: null });
  vi.mocked(getFilesAtCommit).mockReset().mockResolvedValue([{ ...row, type: 'file', is_directory: false }]);
  signIn(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/repo/[username]/[repo]/files', () => {
  it('returns one file of a public repository to anyone, uncached', async () => {
    const res = await get('open', '?path=/src/a.ts');
    expect(res).toMatchObject({ status: 200, cache: 'private, no-store' });
    expect(res.json.file).toMatchObject({ path: 'src/a.ts', content: 'hi' });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('file_at_commit', {
      p_project_id: 'p1', p_path: 'src/a.ts', p_commit_id: null,
    });
  });

  it('passes the commit on', async () => {
    await get('open', `?path=a&commit=${COMMIT}`);
    expect(rpc.mock.calls[0][1].p_commit_id).toBe(COMMIT);
  });

  it('lists files without contents when there is no path', async () => {
    const res = await get('open', '');
    expect(res.json.files).toHaveLength(1);
    expect(res.json.files[0]).not.toHaveProperty('content');
  });

  it.each([
    ['anonymous', null],
    ['a stranger', 'u2'],
    ['someone who has not accepted an invitation', 'u3'],
  ])('answers 404 for a private repository to %s, without reading files', async (_label, userId) => {
    signIn(userId);
    for (const query of ['?path=a', '', '?path=a&commit=nope']) {
      expect(await get('private', query)).toMatchObject({ status: 404, json: { error: 'Repository not found' } });
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(getFilesAtCommit).not.toHaveBeenCalled();
  });

  it('serves a private repository to its owner', async () => {
    signIn('u1');
    expect((await get('private', '?path=a')).status).toBe(200);
  });

  it.each([
    ['?path=', 400],
    ['?path=/', 400],
    ['?path=a%00b', 400],
    ['?path=a&commit=nope', 404],
  ])('rejects %s with %i', async (query, status) => {
    expect((await get('open', query)).status).toBe(status);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('answers 404 for missing files, folders and unknown commits', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    expect((await get('open', '?path=a')).status).toBe(404);
    rpc.mockResolvedValue({ data: [{ ...row, type: 'dir', content: null }], error: null });
    expect((await get('open', '?path=src')).status).toBe(404);
    rpc.mockResolvedValue({ data: null, error: { code: 'PT404', message: 'commit not found' } });
    expect((await get('open', `?path=a&commit=${COMMIT}`)).status).toBe(404);
  });

  it('hides unexpected failures', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42P01', message: 'relation "x" missing' } });
    expect(await get('open', '?path=a')).toMatchObject({ status: 500, json: { error: 'Internal server error' } });
  });
});
