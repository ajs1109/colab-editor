import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendInviteEmail } from '@/emails/send-invite';
import { call, createSessionClient, ids, sampleDb } from '@/test/session-client';
import { createClient } from '@/utils/supabase/server';
import { DELETE, PATCH } from './[id]/route';
import { POST } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/emails/send-invite', () => ({ sendInviteEmail: vi.fn() }));

const secret = { username: 'olivia', repo: 'secret' };
let session: ReturnType<typeof createSessionClient>;

function signIn(userId: string | null) {
  session = createSessionClient(sampleDb(), userId);
  session.rpc.mockResolvedValue({ data: 'new-id', error: null });
  vi.mocked(createClient).mockResolvedValue(session.client);
}

beforeEach(() => {
  signIn(ids.admin);
  vi.mocked(sendInviteEmail).mockReset().mockResolvedValue('sent');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('POST members', () => {
  it('invites by username, without an email', async () => {
    expect(await call(POST, secret, { username: 'oscar', role: 'write' })).toEqual({
      status: 201,
      json: { id: 'new-id', email: 'none' },
    });
    expect(session.rpc).toHaveBeenCalledExactlyOnceWith('invite_member', {
      p_project_id: ids.priv, p_username: 'oscar', p_email: null, p_role: 'write',
    });
    expect(sendInviteEmail).not.toHaveBeenCalled();
  });

  it('invites by email and reports what became of the email', async () => {
    for (const outcome of ['sent', 'failed', 'not_configured'] as const) {
      vi.mocked(sendInviteEmail).mockResolvedValue(outcome);
      const res = await call(POST, secret, { email: ' New@Example.com ', role: 'read' });
      expect(res).toEqual({ status: 201, json: { id: 'new-id', email: outcome } });
    }
    expect(sendInviteEmail).toHaveBeenLastCalledWith({
      to: 'new@example.com', projectId: ids.priv, inviter: 'adam', owner: 'olivia', project: 'secret',
    });
  });

  it('sends nothing if the database refused', async () => {
    session.rpc.mockResolvedValue({ data: null, error: { code: 'PT400', message: 'invalid email address' } });
    expect((await call(POST, secret, { email: 'a@b.co\nBcc: c@d.co', role: 'read' })).status).toBe(400);
    expect(sendInviteEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['a reader', ids.reader, secret, 403],
    ['a stranger', ids.outsider, secret, 404],
    ['a stranger, public', ids.outsider, { ...secret, repo: 'open' }, 403],
    ['a visitor', null, { ...secret, repo: 'open' }, 401],
  ])('refuses %s', async (_label, userId, params, status) => {
    signIn(userId);
    expect((await call(POST, params, { email: 'a@example.com', role: 'read' })).status).toBe(status);
    expect(session.rpc).not.toHaveBeenCalled();
    expect(sendInviteEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['neither', { role: 'read' }], ['both', { username: 'a', email: 'a@example.com', role: 'read' }],
    ['no role', { username: 'oscar' }], ['owner role', { username: 'oscar', role: 'owner' }],
    ['a list of addresses', { email: ['a@example.com', 'b@example.com'], role: 'read' }], ['blank', { username: ' ', role: 'read' }],
    ['a null character', { username: 'a\0', role: 'read' }], ['null', { username: null, role: 'read' }],
  ])('rejects %s', async (_label, body) => {
    expect((await call(POST, secret, body)).status).toBe(400);
    expect(session.rpc).not.toHaveBeenCalled();
  });

  it.each([['PT400', 400], ['PT403', 403], ['PT404', 404], ['PT409', 409], ['PT429', 429], ['XX000', 500]])(
    'answers database error %s with %i, in our own words',
    async (code, status) => {
      session.rpc.mockResolvedValue({ data: null, error: { code, message: 'raw db text' } });
      for (const body of [{ username: 'oscar', role: 'read' }, { email: 'a@example.com', role: 'read' }]) {
        const res = await call(POST, secret, body);
        expect(res.status).toBe(status);
        expect(res.json.error).not.toContain('raw');
      }
    }
  );
});

describe('PATCH and DELETE members/[id]', () => {
  const at = (id: string, repo = 'secret') => ({ username: 'olivia', repo, id });

  it('changes the role of members and pending invitations', async () => {
    for (const id of [ids.readerRow, ids.invitedRow, ids.emailRow]) {
      expect(await call(PATCH, at(id), { role: 'write' })).toEqual({ status: 200, json: { ok: true } });
    }
    expect(session.writes.map(({ ids: [id], values }) => [id, values?.role])).toEqual([
      [ids.readerRow, 'write'], [ids.invitedRow, 'write'], [ids.emailRow, 'write'],
    ]);
  });

  it('protects the owner, from admins and from themself', async () => {
    for (const userId of [ids.admin, ids.owner]) {
      signIn(userId);
      expect((await call(PATCH, at(ids.ownerRow), { role: 'read' })).status).toBe(403);
      expect((await call(DELETE, at(ids.ownerRow))).status).toBe(403);
      expect(session.writes).toEqual([]);
    }
  });

  it('lets a member leave, but not promote themself or remove others', async () => {
    signIn(ids.reader);
    expect((await call(PATCH, at(ids.readerRow), { role: 'admin' })).status).toBe(403);
    expect((await call(DELETE, at(ids.adminRow))).status).toBe(403);
    expect(session.writes).toEqual([]);
    expect((await call(DELETE, at(ids.readerRow))).status).toBe(200);
    expect(session.writes).toMatchObject([{ op: 'delete', ids: [ids.readerRow] }]);
  });

  it('only finds rows of this repository', async () => {
    for (const id of [ids.elsewhereRow, ids.outsider, 'nope']) {
      expect((await call(PATCH, at(id), { role: 'read' })).status).toBe(404);
      expect((await call(DELETE, at(id))).status).toBe(404);
    }
    signIn(ids.outsider);
    expect((await call(DELETE, at(ids.readerRow))).status).toBe(404);
    signIn(null);
    expect((await call(DELETE, at(ids.elsewhereRow, 'open'))).status).toBe(401);
    expect(session.writes).toEqual([]);
  });

  it('rejects other roles', async () => {
    for (const role of ['owner', '', null, undefined]) {
      expect((await call(PATCH, at(ids.readerRow), { role })).status).toBe(400);
    }
  });

  it('notices writes that row-level security refused', async () => {
    session.state.refuseWrites = true;
    expect((await call(PATCH, at(ids.readerRow), { role: 'write' })).status).toBe(403);
    expect((await call(DELETE, at(ids.readerRow))).status).toBe(403);
  });

  it('never asks for the columns the database refuses', async () => {
    await call(PATCH, at(ids.readerRow), { role: 'write' });
    await call(DELETE, at(ids.readerRow));
    for (const columns of session.selects) expect(columns).not.toMatch(/\*|email|invited_by/);
  });
});
