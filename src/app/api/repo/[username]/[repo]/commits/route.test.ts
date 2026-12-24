import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, type FakeDb } from '@/test/fake-supabase';
import { createClient } from '@/utils/supabase/server';
import { POST } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));

const C0 = '00000000-0000-0000-0000-0000000000c0';
const OTHER = '00000000-0000-0000-0000-0000000000c9';
const changes = [{ action: 'create', path: 'a.txt', type: 'file', content: 'hi' }];
let db: FakeDb;
let client: any;

function signIn(id: string | null) {
  client.auth = { getUser: async () => ({ data: { user: id ? { id } : null }, error: null }) };
}

async function post(body: unknown, username = 'ada') {
  const res = await POST(
    new Request('http://localhost/', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ username, repo: 'repo' }) }
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  ({ client, db } = createFakeSupabase({
    tables: {
      users: [{ id: 'u1', name: 'ada' }],
      projects: [{ id: 'p', name: 'repo', created_by: 'u1', is_public: true, head_commit_id: C0 }],
      project_members: [{ project_id: 'p', user_id: 'u2', role: 'read', invitationStatus: 'accepted' }],
      commits: [{ id: C0, project_id: 'p', seq: 1 }],
    },
  }));
  signIn('u1');
  vi.mocked(createClient).mockResolvedValue(client);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/repo/[username]/[repo]/commits', () => {
  it('creates a commit, whatever the case of the username', async () => {
    expect(await post({ message: 'm', changes, baseCommitId: C0 }, 'Ada')).toEqual({
      status: 200,
      json: { commitId: db.projects[0].head_commit_id },
    });
    expect(db.commits).toHaveLength(2);
  });

  it('defaults to the latest commit', async () => {
    expect((await post({ message: 'm', changes })).status).toBe(200);
  });

  it('answers 409 when the base is not the latest commit', async () => {
    db.commits.push({ id: OTHER, project_id: 'p', seq: 2 });
    db.projects[0].head_commit_id = OTHER;
    expect(await post({ message: 'm', changes, baseCommitId: C0 })).toEqual({
      status: 409,
      json: { error: expect.stringContaining('has changed') },
    });
    expect(db.commits).toHaveLength(2);
  });

  it.each([
    ['signed out', null, 401],
    ['reader', 'u2', 403],
    ['stranger', 'u3', 403],
  ])('refuses: %s', async (_label, user, status) => {
    signIn(user);
    expect((await post({ message: 'm', changes })).status).toBe(status);
    expect(db.commits).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['not JSON', '{'],
    ['null', 'null'],
    ['no message', { changes }],
    ['changes not a list', { message: 'm', changes: {} }],
    ['unknown action', { message: 'm', changes: [{ action: 'x', path: 'a' }] }],
    ['base that is not an id', { message: 'm', changes, baseCommitId: 'x' }],
    ['base null', { message: 'm', changes, baseCommitId: null }],
    ['no changes', { message: 'm', changes: [] }],
  ])('answers 400: %s', async (_label, body) => {
    const res = await post(body);
    expect(res).toEqual({ status: 400, json: { error: expect.any(String) } });
  });

  it.each([
    ['too large a file', 'a.txt', 'é'.repeat(524_289), 413],
    ['U+0000', 'a.txt', 'a\0', 422],
    ['bad path', '../a', '', 422],
  ])('answers %s', async (_label, path, content, status) => {
    const res = await post({ message: 'm', changes: [{ action: 'create', type: 'file', path, content }] });
    expect(res.status).toBe(status);
    expect(db.commits).toHaveLength(1);
  });

  it('passes on errors the database raises on purpose and hides all others', async () => {
    const rpc = client.rpc;
    const failWith = (code: string) => {
      client.rpc = (name: string, ...rest: any[]) =>
        name === 'create_commit' ? Promise.resolve({ data: null, error: { code, message: 'db text' } }) : rpc(name, ...rest);
    };
    failWith('PT403');
    expect(await post({ message: 'm', changes })).toEqual({ status: 403, json: { error: 'db text' } });
    failWith('23503');
    expect(await post({ message: 'm', changes })).toEqual({ status: 500, json: { error: 'Internal server error' } });
    expect(console.error).toHaveBeenCalledOnce();
  });
});
