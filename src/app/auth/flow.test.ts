import { describe, expect, it, vi } from 'vitest';
import { authNextPath, callbackUrl, postSignInPath, withNext } from './flow';

describe('authNextPath', () => {
  it('keeps same-origin paths with their query', () => {
    expect(authNextPath('/invites/1?role=read')).toBe('/invites/1?role=read');
    expect(authNextPath(['/a', '/b'])).toBe('/a');
  });

  it.each([null, undefined, '', 'https://evil.com', '//evil.com', '/\\evil.com', '/\t/evil.com', '/\n\\evil.com'])(
    'falls back for %j',
    (next) => expect(authNextPath(next)).toBe('/projects')
  );
});

it('withNext and callbackUrl encode next and omit the default', () => {
  expect(withNext('/login', '/a?b=c&d')).toBe('/login?next=%2Fa%3Fb%3Dc%26d');
  expect(withNext('/login', '/projects')).toBe('/login');
  expect(callbackUrl('https://app.test', '/a')).toBe('https://app.test/auth/callback?next=%2Fa');
});

describe('postSignInPath', () => {
  const client = (result: unknown) => {
    const query: any = { maybeSingle: async () => result };
    query.select = vi.fn(() => query);
    query.eq = vi.fn(() => query);
    return { from: vi.fn(() => query) } as any;
  };

  it.each([
    ['a username', { data: { name: 'ann' }, error: null }, '/a'],
    ['no username', { data: { name: null }, error: null }, '/profile/setup?next=%2Fa'],
    ['a blank username', { data: { name: ' ' }, error: null }, '/profile/setup?next=%2Fa'],
    ['no row', { data: null, error: null }, '/profile/setup?next=%2Fa'],
  ])('with %s', async (_label, result, expected) => {
    expect(await postSignInPath(client(result), 'u', '/a')).toBe(expected);
  });

  it('does not block sign-in when the lookup fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await postSignInPath(client({ data: null, error: { message: 'x' } }), 'u', '/a')).toBe('/a');
    log.mockRestore();
  });

  it('lets a password reset finish before asking for a username', async () => {
    const supabase = client({ data: { name: null }, error: null });
    expect(await postSignInPath(supabase, 'u', '/auth/reset-password')).toBe('/auth/reset-password');
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
