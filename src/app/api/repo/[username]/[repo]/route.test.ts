import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, createSessionClient, ids, sampleDb } from '@/test/session-client';
import { createClient } from '@/utils/supabase/server';
import { DELETE, PATCH } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));

const secret = { username: 'olivia', repo: 'secret' };
const open = { username: 'olivia', repo: 'open' };
let session: ReturnType<typeof createSessionClient>;

function signIn(userId: string | null) {
  session = createSessionClient(sampleDb(), userId);
  vi.mocked(createClient).mockResolvedValue(session.client);
}

beforeEach(() => {
  signIn(ids.admin);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('PATCH /api/repo/[username]/[repo]', () => {
  it('changes only what was sent and returns the new address', async () => {
    expect(await call(PATCH, secret, { name: 'New.Name' })).toEqual({ status: 200, json: { url: '/olivia/New.Name' } });
    expect(session.writes).toEqual([
      { table: 'projects', op: 'update', ids: [ids.priv], values: { name: 'New.Name', updated_at: expect.any(String) } },
    ]);
    signIn(ids.owner);
    const res = await call(PATCH, { ...secret, username: 'OLIVIA' }, { description: ' d ', isPublic: true, closed: false });
    expect(res.json).toEqual({ url: '/olivia/secret' });
    expect(session.writes[0].values).toEqual({ description: 'd', is_public: true, closed: false, updated_at: expect.any(String) });
  });

  it('never takes other columns from the body', async () => {
    await call(PATCH, secret, { closed: true, created_by: ids.admin, id: 'x', head_commit_id: null });
    expect(Object.keys(session.writes[0].values!).sort()).toEqual(['closed', 'updated_at']);
  });

  it.each([
    ['a reader', ids.reader, secret, 403],
    ['a stranger, private', ids.outsider, secret, 404],
    ['an invited person', ids.invited, secret, 404],
    ['a stranger, public', ids.outsider, open, 403],
    ['a visitor, public', null, open, 401],
    ['a visitor, private', null, secret, 404],
  ])('refuses %s', async (_label, userId, params, status) => {
    signIn(userId);
    expect((await call(PATCH, params, { closed: true })).status).toBe(status);
    expect(session.writes).toEqual([]);
  });

  it.each([
    ['not JSON', '{'], ['null', 'null'], ['an array', []], ['nothing', {}], ['only unknown keys', { x: 1 }],
    ['wrong types', { closed: 'true' }], ['null description', { description: null }], ['bad name', { name: 'a b' }],
    ['.git', { name: 'a.git' }], ['a path', { name: '../x' }], ['long description', { description: 'x'.repeat(501) }],
  ])('rejects %s', async (_label, body) => {
    expect((await call(PATCH, secret, body)).status).toBe(400);
    expect(session.writes).toEqual([]);
  });

  it.each([['PT400', 400], ['PT409', 409], ['23505', 409], ['42501', 500]])(
    'answers database error %s with %i, in our own words',
    async (code, status) => {
      session.state.writeError = { code, message: 'raw db text' };
      const res = await call(PATCH, secret, { name: 'taken' });
      expect(res.status).toBe(status);
      expect(res.json.error).not.toContain('raw');
    }
  );

  it('notices an update that row-level security refused', async () => {
    session.state.refuseWrites = true;
    expect((await call(PATCH, secret, { closed: true })).status).toBe(403);
  });
});

describe('DELETE /api/repo/[username]/[repo]', () => {
  it('lets the owner delete by repeating the name', async () => {
    signIn(ids.owner);
    expect(await call(DELETE, secret, { confirm: 'secret' })).toEqual({ status: 200, json: { ok: true } });
    expect(session.writes).toEqual([{ table: 'projects', op: 'delete', values: undefined, ids: [ids.priv] }]);
  });

  it.each([['another name', { confirm: 'Secret' }], ['no name', {}], ['no body', undefined]])('refuses %s', async (_label, body) => {
    signIn(ids.owner);
    expect((await call(DELETE, secret, body)).status).toBe(400);
    expect(session.writes).toEqual([]);
  });

  it.each([['an admin', ids.admin, 403], ['a reader', ids.reader, 403], ['a stranger', ids.outsider, 404]])(
    'refuses %s',
    async (_label, userId, status) => {
      signIn(userId);
      expect((await call(DELETE, secret, { confirm: 'secret' })).status).toBe(status);
      expect(session.writes).toEqual([]);
    }
  );

  it('notices a delete that row-level security refused', async () => {
    signIn(ids.owner);
    session.state.refuseWrites = true;
    expect((await call(DELETE, secret, { confirm: 'secret' })).status).toBe(403);
  });
});
