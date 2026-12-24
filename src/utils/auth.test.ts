import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authApi, usersQuery, from } = vi.hoisted(() => {
  const usersQuery = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
  return {
    usersQuery,
    from: vi.fn(() => usersQuery),
    authApi: {
      signUp: vi.fn(),
      signInWithPassword: vi.fn(),
      signInWithOAuth: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      updateUser: vi.fn(),
    },
  };
});
// useAccessStore creates its own client on import.
vi.mock('../lib/apiClient', () => ({ supabase: { auth: authApi, from }, createClient: () => ({}) }));

import { auth } from './auth';
import { getAuthError } from './auth-errors';

const CALLBACK = 'https://app.test/auth/callback';
const fail = (code: string, message = code) => ({
  data: { user: null, session: null },
  error: { code, message },
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('location', { origin: 'https://app.test' });
  from.mockReturnValue(usersQuery);
  usersQuery.select.mockReturnValue(usersQuery);
  usersQuery.eq.mockReturnValue(usersQuery);
  usersQuery.maybeSingle.mockResolvedValue({ data: { name: 'ann' }, error: null });
});

describe('signUp', () => {
  it.each([
    ['a new account', { data: { user: { id: 'u', identities: [{}] }, session: null }, error: null }],
    ['a registered address (obfuscated)', { data: { user: { id: 'x', identities: [] }, session: null }, error: null }],
    ['a registered address (error)', fail('user_already_exists', 'User already registered')],
    ['a second attempt within a minute', fail('over_email_send_rate_limit')],
  ])('gives the same answer for %s, without touching the users table', async (_label, response) => {
    authApi.signUp.mockResolvedValue(response);
    await expect(auth.signUp('a@x.io', 'secret1')).resolves.toEqual({ redirectTo: null });
    expect(from).not.toHaveBeenCalled();
  });

  it('carries a safe next through the confirmation email', async () => {
    authApi.signUp.mockResolvedValue({ data: { user: null, session: null }, error: null });
    const redirect = () => authApi.signUp.mock.lastCall![0].options.emailRedirectTo;

    await auth.signUp(' a@x.io ', 'secret1', '/invites/1?role=read');
    expect(authApi.signUp.mock.lastCall![0].email).toBe('a@x.io');
    expect(redirect()).toBe(`${CALLBACK}?next=%2Finvites%2F1%3Frole%3Dread`);

    await auth.signUp('a@x.io', 'secret1', '//evil.com');
    expect(redirect()).toBe(CALLBACK);
  });

  it('goes to profile setup when email confirmation is off', async () => {
    authApi.signUp.mockResolvedValue({
      data: { user: { id: 'u' }, session: { user: { id: 'u' } } },
      error: null,
    });
    usersQuery.maybeSingle.mockResolvedValue({ data: { name: null }, error: null });
    await expect(auth.signUp('a@x.io', 'secret1')).resolves.toEqual({ redirectTo: '/profile/setup' });
  });

  it('reports errors that say nothing about the address', async () => {
    authApi.signUp.mockResolvedValue(fail('weak_password'));
    await expect(auth.signUp('a@x.io', 'x')).rejects.toMatchObject({ code: 'weak_password' });
  });
});

describe('signIn', () => {
  it('returns next, or profile setup first when there is no username', async () => {
    authApi.signInWithPassword.mockResolvedValue({ data: { user: { id: 'u' } }, error: null });
    await expect(auth.signIn('a@x.io', 'p', '/ann/repo')).resolves.toEqual({ redirectTo: '/ann/repo' });
    expect(usersQuery.select).toHaveBeenCalledWith('name');

    usersQuery.maybeSingle.mockResolvedValue({ data: { name: null }, error: null });
    await expect(auth.signIn('a@x.io', 'p', '/ann/repo')).resolves.toEqual({
      redirectTo: '/profile/setup?next=%2Fann%2Frepo',
    });
  });

  it('throws on wrong credentials', async () => {
    authApi.signInWithPassword.mockResolvedValue(fail('invalid_credentials'));
    await expect(auth.signIn('a@x.io', 'p')).rejects.toMatchObject({ code: 'invalid_credentials' });
  });
});

describe('signInWithOAuth', () => {
  it('ignores an unsafe next', async () => {
    authApi.signInWithOAuth.mockResolvedValue({ data: {}, error: null });
    await auth.signInWithOAuth('github', 'https://evil.com');
    expect(authApi.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'github',
      options: { redirectTo: CALLBACK },
    });
  });
});

describe('password reset', () => {
  it.each([
    ['success', null],
    ['per-address limit', { code: 'over_email_send_rate_limit' }],
    ['email sending failure', { name: 'AuthRetryableFetchError', status: 500, message: 'Error sending recovery email' }],
  ])('always requests the email and resolves alike: %s', async (_label, error) => {
    authApi.resetPasswordForEmail.mockResolvedValue({ data: {}, error });
    await expect(auth.resetPasswordRequest('a@x.io')).resolves.toBeUndefined();
    expect(authApi.resetPasswordForEmail).toHaveBeenCalledWith('a@x.io', {
      redirectTo: `${CALLBACK}?next=%2Fauth%2Freset-password`,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'over_request_rate_limit' },
    { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' },
  ])('reports errors unrelated to the account: %j', async (error) => {
    authApi.resetPasswordForEmail.mockResolvedValue({ data: null, error });
    await expect(auth.resetPasswordRequest('a@x.io')).rejects.toBe(error);
  });

  it('continues into the app after the new password is saved', async () => {
    authApi.updateUser.mockResolvedValue({ data: { user: { id: 'u' } }, error: null });
    await expect(auth.resetPassword('new-secret')).resolves.toEqual({ redirectTo: '/projects' });
    expect(authApi.updateUser).toHaveBeenCalledWith({ password: 'new-secret' });
  });
});

describe('getAuthError', () => {
  it('never says that an address is registered', () => {
    for (const error of [
      { code: 'user_already_exists', message: 'User already registered' },
      { code: 'email_exists' },
      { code: '23505' },
    ]) {
      expect(getAuthError(error)).toEqual({
        type: 'Default',
        message: 'An error occurred. Please try again.',
      });
    }
  });

  it('answers a banned account like a wrong password', () => {
    expect(getAuthError({ code: 'user_banned' })).toEqual(getAuthError({ code: 'invalid_credentials' }));
  });

  it.each([
    [{ code: 'email_not_confirmed' }, 'EmailNotConfirmed'],
    [{ code: 'same_password' }, 'SamePassword'],
    [{ name: 'AuthSessionMissingError' }, 'SessionMissing'],
    [{ message: 'Unable to validate email address: invalid format' }, 'InvalidEmail'],
    [null, 'Default'],
  ])('maps %j to %s', (error, type) => {
    expect(getAuthError(error).type).toBe(type);
  });
});
