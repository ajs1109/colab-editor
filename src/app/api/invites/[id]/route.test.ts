import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { call, createSessionClient, ids, sampleDb } from '@/test/session-client';
import { createClient } from '@/utils/supabase/server';
import { POST } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));

let session: ReturnType<typeof createSessionClient>;
function signIn(userId: string | null, answer: { code: string; message: string } | null = null) {
  session = createSessionClient(sampleDb(), userId);
  session.rpc.mockImplementation(async (name) =>
    name === 'project_role' ? { data: 'read', error: null } : { data: null, error: answer }
  );
  vi.mocked(createClient).mockResolvedValue(session.client);
}

beforeEach(() => {
  signIn(ids.invited);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

it('accepts and says where the project is', async () => {
  expect(await call(POST, { id: ids.priv }, { accept: true })).toEqual({ status: 200, json: { ok: true, url: '/olivia/secret' } });
  expect(session.rpc).toHaveBeenCalledWith('respond_to_invite', { p_project_id: ids.priv, p_accept: true });
});

it('declines', async () => {
  expect((await call(POST, { id: ids.priv }, { accept: false })).json).toEqual({ ok: true, url: '/projects' });
  expect(session.rpc).toHaveBeenCalledExactlyOnceWith('respond_to_invite', { p_project_id: ids.priv, p_accept: false });
});

it('answers the same for every invitation that is not there', async () => {
  signIn(ids.outsider, { code: 'PT404', message: 'no pending invitation' });
  const missing = await call(POST, { id: ids.priv }, { accept: true });
  expect(missing.status).toBe(404);
  expect(await call(POST, { id: ids.outsider }, { accept: true })).toEqual(missing);
  expect(await call(POST, { id: 'nope' }, { accept: true })).toEqual(missing);
});

it('rejects signed-out callers, malformed bodies and hides unexpected errors', async () => {
  for (const body of ['{', {}, { accept: 'true' }, { accept: null }]) {
    expect((await call(POST, { id: ids.priv }, body)).status).toBe(400);
  }
  signIn(null);
  expect((await call(POST, { id: ids.priv }, { accept: true })).status).toBe(401);
  expect(session.rpc).not.toHaveBeenCalled();
  signIn(ids.invited, { code: '42P01', message: 'raw' });
  expect(await call(POST, { id: ids.priv }, { accept: true })).toEqual({ status: 500, json: { error: 'Internal server error' } });
});
