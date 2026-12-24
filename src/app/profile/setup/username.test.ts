import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeUsername, saveUsername, usernameAvailabilityError, usernameFormatError } from './username';

describe('usernameFormatError', () => {
  it.each(['abc', 'a_b-9', 'a'.repeat(20), normalizeUsername('  Alice ')])('accepts %j', (name) =>
    expect(usernameFormatError(name)).toBeNull()
  );
  it.each(['', 'ab', 'a'.repeat(21), 'Alice', 'a b', 'a.b', 'josé', 'abc\n'])('rejects %j', (name) =>
    expect(usernameFormatError(name)).toEqual(expect.any(String))
  );
});

describe('usernameAvailabilityError', () => {
  const client = (tables: Record<string, unknown>) =>
    ({ from: (t: string) => ({ select: () => ({ eq: () => ({ limit: async () => tables[t] }) }) }) }) as any;
  const none = { data: [], error: null };
  const broken = { data: null, error: { message: 'x' } };

  it('tells free, taken, reserved and unknown apart', async () => {
    const check = (users: unknown, reserved_names: unknown) =>
      usernameAvailabilityError(client({ users, reserved_names }), 'ann');
    expect(await check(none, none)).toBeNull();
    expect(await check({ data: [{ id: 'u' }], error: null }, broken)).toMatch(/taken/);
    expect(await check(none, { data: [{ name: 'ann' }], error: null })).toMatch(/reserved/);
    expect(await check(none, broken)).toBeUndefined();
    expect(await check(broken, none)).toBeUndefined();
  });
});

describe('saveUsername', () => {
  const update = vi.fn();
  const eq = vi.fn();
  const client = (result: unknown, user: unknown = { id: 'u' }) => {
    const query = { update, eq, select: async () => result };
    update.mockReturnValue(query);
    eq.mockReturnValue(query);
    return { auth: { getUser: async () => ({ data: { user } }) }, from: () => query } as any;
  };
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    update.mockReset();
    eq.mockReset();
  });

  it('updates only the own row and only columns users may change', async () => {
    expect(await saveUsername(client({ data: [{ id: 'u' }], error: null }), 'ann')).toEqual({ status: 'saved' });
    expect(update).toHaveBeenCalledWith({ name: 'ann', updated_at: expect.any(String) });
    expect(eq).toHaveBeenCalledWith('id', 'u');
  });

  it.each([
    ['23505', /taken/],
    ['PT409', /reserved/],
    ['PT400', /not valid/],
    ['XX000', /try again/],
  ])('explains error %s', async (code, message) => {
    expect(await saveUsername(client({ data: null, error: { code } }), 'ann')).toEqual({
      status: 'error',
      message: expect.stringMatching(message),
    });
  });

  it('does not report success when no row was updated', async () => {
    expect(await saveUsername(client({ data: [], error: null }), 'ann')).toMatchObject({ status: 'error' });
  });

  it('stops before saving when signed out or badly formatted', async () => {
    expect(await saveUsername(client({}, null), 'ann')).toEqual({ status: 'signed-out' });
    expect(await saveUsername(client({}), 'No Good')).toMatchObject({ status: 'error' });
    expect(update).not.toHaveBeenCalled();
  });
});
