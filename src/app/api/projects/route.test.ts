import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase } from '@/test/fake-supabase';
import { createClient } from '@/utils/supabase/server';
import { POST } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));

const valid = { name: 'My-Repo', description: ' A demo ', isPublic: true, readme: '# Hi\n' };
const rpc = vi.fn();

function signIn(userId: string | null, users: Record<string, unknown>[] = [{ id: 'u1', name: 'ada' }]) {
  const { client } = createFakeSupabase({ tables: { users } });
  const auth = { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) };
  vi.mocked(createClient).mockResolvedValue({ from: client.from, rpc, auth } as any);
}

async function post(body: unknown) {
  const res = await POST(
    new Request('http://localhost/api/projects', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: 'p1', error: null });
  signIn('u1');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/projects', () => {
  it('creates the project and returns its url', async () => {
    expect(await post(valid)).toEqual({ status: 201, json: { id: 'p1', url: '/ada/My-Repo' } });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('create_project', {
      p_name: 'My-Repo',
      p_description: 'A demo',
      p_is_public: true,
      p_readme: '# Hi\n',
    });
  });

  it('treats description and readme as optional', async () => {
    expect((await post({ name: 'x', isPublic: false })).status).toBe(201);
    expect(rpc.mock.calls[0][1]).toEqual({ p_name: 'x', p_description: '', p_is_public: false, p_readme: '' });
  });

  it('ignores user ids in the body', async () => {
    signIn('u1', [{ id: 'u1', name: 'ada' }, { id: 'u2', name: 'eve' }]);
    const res = await post({ ...valid, userId: 'u2', user_id: 'u2', created_by: 'u2' });
    expect(res.json.url).toBe('/ada/My-Repo');
    expect(JSON.stringify(rpc.mock.calls)).not.toContain('u2');
  });

  it('rejects signed-out callers', async () => {
    signIn(null);
    expect(await post(valid)).toEqual({ status: 401, json: { error: 'You must be signed in' } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['no username yet', [{ id: 'u1', name: null }]],
    ['no profile row', []],
  ])('sends the user to profile setup: %s', async (_label, users) => {
    signIn('u1', users);
    const res = await post(valid);
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: expect.any(String), redirect: '/profile/setup' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', '{'],
    ['null', 'null'],
    ['an array', []],
    ['missing name', { ...valid, name: undefined }],
    ['non-string name', { ...valid, name: 1 }],
    ['non-string description', { ...valid, description: {} }],
    ['non-boolean isPublic', { ...valid, isPublic: 'false' }],
    ['non-string readme', { ...valid, readme: null }],
    ['bad name', { ...valid, name: 'my repo' }],
    ['.git name', { ...valid, name: 'repo.git' }],
    ['long description', { ...valid, description: 'x'.repeat(501) }],
    ['oversized readme', { ...valid, readme: 'x'.repeat(1_048_577) }],
  ])('rejects a malformed body: %s', async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ error: expect.any(String) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['PT400', 400],
    ['PT401', 401],
    ['PT409', 409],
    ['PT413', 413],
    ['PT429', 429],
  ])('maps RPC error %s to %i without its raw message', async (code, status) => {
    rpc.mockResolvedValue({ data: null, error: { code, message: 'raw db text' } });
    const res = await post(valid);
    expect(res.status).toBe(status);
    expect(res.json).toEqual({ error: expect.any(String) });
    expect(res.json.error).not.toContain('raw db text');
  });

  it('hides unexpected failures', async () => {
    const generic = { status: 500, json: { error: 'Internal server error' } };
    rpc.mockResolvedValue({ data: null, error: { code: '42P01', message: 'relation "secret" missing' } });
    expect(await post(valid)).toEqual(generic);
    rpc.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1'));
    expect(await post(valid)).toEqual(generic);
  });
});
