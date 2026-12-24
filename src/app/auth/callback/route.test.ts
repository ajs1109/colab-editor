import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { exchangeCodeForSession, maybeSingle } = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  maybeSingle: vi.fn(),
}));
vi.mock('@/utils/supabase/server', () => ({
  createClient: async () => ({
    auth: { exchangeCodeForSession },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
  }),
}));

import { GET } from './route';
import { AUTH_ERROR_MESSAGES, authErrorMessage } from '../error-reasons';

const visit = async (query: string) =>
  (await GET(new Request(`https://app.test/auth/callback${query}`))).headers.get('location');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  exchangeCodeForSession.mockResolvedValue({ data: { user: { id: 'u' } }, error: null });
  maybeSingle.mockResolvedValue({ data: { name: 'ann' }, error: null });
});
afterEach(() => vi.restoreAllMocks());

describe('GET /auth/callback', () => {
  it('signs in and goes to next', async () => {
    expect(await visit('?code=abc&next=%2Finvites%2F1%3Frole%3Dread')).toBe('https://app.test/invites/1?role=read');
    expect(exchangeCodeForSession).toHaveBeenCalledWith('abc');
    expect(await visit('?code=abc')).toBe('https://app.test/projects');
  });

  it('asks for a username first, keeping next', async () => {
    maybeSingle.mockResolvedValue({ data: { name: null }, error: null });
    expect(await visit('?code=abc&next=%2Finvites%2F1%3Frole%3Dread')).toBe(
      'https://app.test/profile/setup?next=%2Finvites%2F1%3Frole%3Dread'
    );
    expect(await visit('?code=abc&next=%2Fauth%2Freset-password')).toBe('https://app.test/auth/reset-password');
  });

  it.each(['%2F%2Fevil.com', 'https%3A%2F%2Fevil.com', '%2F%09%2Fevil.com', '%2F%5Cevil.com'])(
    'never leaves the site: next=%s',
    async (next) => expect(await visit(`?code=abc&next=${next}`)).toBe('https://app.test/projects')
  );

  it.each([
    ['?error=access_denied&error_code=otp_expired', 'expired'],
    ['?error=access_denied', 'cancelled'],
    ['?error=<b>hi</b>', 'unknown'],
    ['', 'unknown'],
  ])('explains a failed link: %s', async (query, reason) => {
    expect(await visit(query)).toBe(`https://app.test/auth/auth-error?reason=${reason}`);
  });

  it('explains a link opened in another browser', async () => {
    exchangeCodeForSession.mockResolvedValue({ data: {}, error: { code: 'pkce_code_verifier_not_found', message: 'x' } });
    expect(await visit('?code=abc')).toBe('https://app.test/auth/auth-error?reason=other_browser');
  });
});

it('authErrorMessage only returns known texts', () => {
  expect(authErrorMessage('expired')).toBe(AUTH_ERROR_MESSAGES.expired);
  for (const reason of ['Call us at 555', 'toString', ['expired'], undefined]) {
    expect(authErrorMessage(reason)).toBe(AUTH_ERROR_MESSAGES.unknown);
  }
});
