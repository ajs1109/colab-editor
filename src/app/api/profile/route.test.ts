import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/utils/supabase/server';
import { PATCH } from './route';

vi.mock('@/utils/supabase/server', () => ({ createClient: vi.fn() }));

const USER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const URL_BASE = 'https://ref.supabase.co/storage/v1/object/public/avatars/';
const NOW = Date.parse('2026-12-24T12:00:00Z');

let row: Record<string, any> | null;
let files: { name: string; created_at: string }[];
let updateError: { code: string; message: string } | null;
let updates: { values: Record<string, unknown>; id: string }[];
const remove = vi.fn();
const list = vi.fn();

function signIn(userId: string | null) {
  const from = () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
    update: (values: Record<string, unknown>) => ({
      eq: (_column: string, id: string) => {
        updates.push({ values, id });
        const result = updateError ? { data: null, error: updateError } : { data: row && { ...row, ...values }, error: null };
        return { select: () => ({ maybeSingle: async () => result }) };
      },
    }),
  });
  const bucket = { list, remove, getPublicUrl: (path: string) => ({ data: { publicUrl: URL_BASE + path } }) };
  vi.mocked(createClient).mockResolvedValue({
    from,
    storage: { from: () => bucket },
    auth: { getUser: async () => ({ data: { user: userId && { id: userId } } }) },
  } as any);
}

async function patch(body: unknown) {
  const res = await PATCH(
    new Request('http://localhost/api/profile', {
      method: 'PATCH',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  row = { name: 'ada', description: null, links: null, avatar: null };
  files = [];
  updateError = null;
  updates = [];
  list.mockReset().mockImplementation(async (_folder: string, { search = '' } = {}) => ({
    data: files.filter(({ name }) => name.includes(search)),
    error: null,
  }));
  remove.mockReset().mockResolvedValue({ data: [], error: null });
  signIn(USER);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PATCH /api/profile', () => {
  it('saves the tidied values on the row of the signed-in user', async () => {
    const { status, json } = await patch({ name: 'Ada', description: ' hi ', links: [{ label: 'x', url: 'x.io' }] });
    expect(status).toBe(200);
    expect(updates).toEqual([
      {
        id: USER,
        values: {
          name: 'ada',
          description: 'hi',
          links: [{ id: expect.any(String), label: 'x', url: 'https://x.io/' }],
          updated_at: new Date(NOW).toISOString(),
        },
      },
    ]);
    expect(json.profile).toMatchObject({ name: 'ada', description: 'hi' });
    expect(list).not.toHaveBeenCalled();
  });

  it('refuses signed-out callers, bad JSON and unknown or invalid fields', async () => {
    expect((await patch('{')).status).toBe(400);
    for (const body of [{}, { email: 'x@y.z' }, { id: OTHER, description: 'x' }, { links: [{ label: 'a', url: 'javascript:1a' }] }]) {
      expect((await patch(body)).status).toBe(400);
    }
    signIn(null);
    expect(await patch({ description: 'x' })).toEqual({ status: 401, json: { error: 'You must be signed in' } });
    expect(updates).toEqual([]);
  });

  it.each([
    ['23505', 'users_name_key', 409, /taken/],
    ['PT409', 'username was given up recently and is on hold', 409, /recently/],
    ['PT409', 'username is reserved', 409, /reserved/],
    ['PT429', 'raw text', 429, /too many times recently/],
    ['42501', 'secret detail', 500, /^Internal server error$/],
  ])('explains database error %s (%s)', async (code, message, status, text) => {
    updateError = { code, message };
    expect(await patch({ name: 'bob' })).toEqual({ status, json: { error: expect.stringMatching(text) } });
  });

  it('does not report success without a profile row', async () => {
    row = null;
    expect((await patch({ description: 'x' })).status).toBe(404);
  });
});

describe('avatars', () => {
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

  it('takes an uploaded file, then removes the old one and forgotten uploads', async () => {
    row!.avatar = `${URL_BASE}${USER}/previous.png`;
    files = [
      { name: 'forgotten.png', created_at: at(61) },
      { name: 'othertab.png', created_at: at(2) },
      { name: 'previous.png', created_at: at(5) },
      { name: 'newphoto.png', created_at: at(0) },
      { name: 'not-an-avatar.txt', created_at: at(999) },
    ];
    expect((await patch({ avatar: `${USER}/newphoto.png` })).json.profile.avatar).toBe(`${URL_BASE}${USER}/newphoto.png`);
    expect(remove).toHaveBeenCalledExactlyOnceWith([`${USER}/forgotten.png`, `${USER}/previous.png`]);
  });

  it('removes the file along with the picture', async () => {
    row!.avatar = `${URL_BASE}${USER}/previous.png`;
    files = [{ name: 'previous.png', created_at: at(5) }];
    expect((await patch({ avatar: null })).json.profile.avatar).toBeNull();
    expect(remove).toHaveBeenCalledExactlyOnceWith([`${USER}/previous.png`]);
  });

  it('keeps the file when the same picture is saved again', async () => {
    row!.avatar = `${URL_BASE}${USER}/previous.png`;
    files = [{ name: 'previous.png', created_at: at(500) }];
    expect((await patch({ avatar: `${USER}/previous.png` })).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
  });

  it('accepts nothing but an existing file in the own folder', async () => {
    files = [{ name: 'newphoto.png', created_at: at(0) }];
    for (const avatar of [
      `${OTHER}/newphoto.png`, `${USER}/../${OTHER}/newphoto.png`, `${USER}/missing1.png`, `${USER}/newphoto.svg`,
      `${URL_BASE}${USER}/newphoto.png`, 'https://evil.example/x.png', '',
    ]) {
      expect(await patch({ avatar })).toEqual({ status: 400, json: { error: 'Upload a picture first' } });
    }
    expect(updates).toEqual([]);
  });

  it('still succeeds when the clean-up fails', async () => {
    files = [{ name: 'newphoto.png', created_at: at(0) }, { name: 'forgotten.png', created_at: at(99) }];
    remove.mockResolvedValue({ data: null, error: new Error('storage is down') });
    expect((await patch({ avatar: `${USER}/newphoto.png` })).status).toBe(200);
  });
});
