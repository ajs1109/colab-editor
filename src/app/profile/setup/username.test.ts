import { describe, expect, it } from 'vitest';
import {
  normalizeUsername,
  usernameAvailabilityError,
  usernameDatabaseError,
  usernameFormatError,
} from './username';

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
    ({
      from: (t: string) => ({ select: () => ({ eq: () => ({ limit: async () => tables[t] }) }) }),
      rpc: async (name: string) => tables[name],
    }) as any;
  const none = { data: [], error: null };
  const no = { data: false, error: null };
  const broken = { data: null, error: { message: 'x' } };

  it('tells free, taken, reserved, on hold and unknown apart', async () => {
    const check = (users: unknown, reserved_names: unknown, username_on_hold: unknown = no) =>
      usernameAvailabilityError(client({ users, reserved_names, username_on_hold }), 'ann');
    expect(await check(none, none)).toBeNull();
    expect(await check({ data: [{ id: 'u' }], error: null }, broken)).toMatch(/taken/);
    expect(await check(none, { data: [{ name: 'ann' }], error: null })).toMatch(/reserved/);
    expect(await check(none, none, { data: true, error: null })).toMatch(/recently/);
    expect(await check(none, broken)).toBeUndefined();
    expect(await check(broken, none)).toBeUndefined();
    expect(await check(none, none, broken)).toBeUndefined();
  });
});

describe('usernameDatabaseError', () => {
  it.each([
    ['23505', 'duplicate key', 409, /taken/],
    ['PT409', 'username is reserved', 409, /reserved/],
    ['PT409', 'username was given up recently and is on hold', 409, /recently/],
    ['PT400', 'username must be', 400, /not valid/],
  ])('explains %s %s', (code, message, status, text) => {
    expect(usernameDatabaseError({ code, message })).toEqual({ status, error: expect.stringMatching(text) });
  });
  it('leaves other errors alone', () => {
    expect(usernameDatabaseError({ code: '42501', message: 'permission denied' })).toBeNull();
    expect(usernameDatabaseError({ message: 'x' })).toBeNull();
  });
});
