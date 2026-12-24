import { describe, expect, it } from 'vitest';
import { decideRoute, needsUsernameLookup, type RouteRequest } from './route-access';

type Visitor = Pick<RouteRequest, 'signedIn' | 'hasUsername'>;
const anonymous: Visitor = { signedIn: false, hasUsername: null };
const newcomer: Visitor = { signedIn: true, hasUsername: false };
const member: Visitor = { signedIn: true, hasUsername: true };
const unknown: Visitor = { signedIn: true, hasUsername: null }; // the lookup failed

/** 'next', '401', or the redirect target. */
function decide(visitor: Visitor, url: string, method = 'GET') {
  const { pathname, search } = new URL(url, 'http://localhost');
  const decision = decideRoute({ method, pathname, search, ...visitor });
  if (decision.action === 'redirect') return decision.to;
  return decision.action === 'unauthorized' ? '401' : 'next';
}
const enc = encodeURIComponent;

describe('decideRoute', () => {
  it.each([
    '/', '/login', '/create-account?next=/x', '/forgot-password',
    '/auth/callback?code=1', '/auth/reset-password', '/auth/auth-error',
    '/u/ada', '/profile/123',
    '/ada/repo', '/ada/repo/commits?page=2', '/ada/repo/commit/abc',
    '/ada/repo/edit/src/a.ts', '/ada/repo/edit/logo.svg',
  ])('lets anonymous visitors open %s', (url) => {
    expect(decide(anonymous, url)).toBe('next');
  });

  it.each([
    ['/projects', '/login'], // the default destination needs no `next`
    ['/new-project', '/login?next=%2Fnew-project'],
    ['/profile', '/login?next=%2Fprofile'],
    ['/invites/123', '/login?next=%2Finvites%2F123'],
    ['/ada/repo/settings', '/login?next=%2Fada%2Frepo%2Fsettings'],
    ['/ada', '/login?next=%2Fada'],
    ['/projects/foo', '/login?next=%2Fprojects%2Ffoo'], // not a user called "projects"
    ['/projects?tab=a&q=b', `/login?next=${enc('/projects?tab=a&q=b')}`],
    ['/new-project?next=/evil', `/login?next=${enc('/new-project?next=/evil')}`],
    ['/profile/setup', '/login'],
    ['/profile/setup?next=/ada/repo', '/login?next=%2Fada%2Frepo'],
    ['/profile/setup?next=//evil.com', '/login'],
  ])('sends anonymous visitors from %s to %s', (url, to) => {
    expect(decide(anonymous, url)).toBe(to);
  });

  it.each([
    ['/login', '/projects'],
    ['/create-account', '/projects'],
    ['/login?next=/ada/repo', '/ada/repo'],
    ['/login?next=https://evil.com', '/projects'],
    ['/login?next=//evil.com', '/projects'],
    ['/login?next=/%09/evil.com', '/projects'],
    ['/profile/setup', '/projects'],
    ['/profile/setup?next=/ada/repo', '/ada/repo'],
    ['/profile/setup?next=//evil.com', '/projects'],
    ['/', 'next'],
    ['/projects', 'next'],
    ['/auth/reset-password', 'next'],
    ['/ada/repo/settings', 'next'],
  ])('user with a username: %s -> %s', (url, expected) => {
    expect(decide(member, url)).toBe(expected);
  });

  it.each([
    ['/projects', '/profile/setup'],
    ['/ada/repo?tab=x', `/profile/setup?next=${enc('/ada/repo?tab=x')}`],
    ['/invites/1', '/profile/setup?next=%2Finvites%2F1'],
    ['/profile/setup?next=/invites/1', 'next'],
    ['/login?next=/invites/1', '/invites/1'],
    ['/auth/callback', 'next'],
    ['/auth/reset-password', 'next'],
  ])('user without a username: %s -> %s', (url, expected) => {
    expect(decide(newcomer, url)).toBe(expected);
  });

  it('does not send anyone to setup when the username lookup failed', () => {
    expect(decide(unknown, '/projects')).toBe('next');
    expect(decide(unknown, '/profile/setup')).toBe('next');
  });

  it.each([
    ['/api/projects', 'POST', '401'],
    ['/api/repo/ada/repo/commits', 'POST', '401'],
    ['/api/repo/ada/repo/files?path=a', 'GET', 'next'],
    ['/api/repo/ada/repo/files', 'POST', '401'],
    ['/api/repo/ada/repo/zip?commit=x', 'GET', 'next'],
    ['/api/repo/ada/repo/members', 'GET', '401'],
    ['/api/repo/ada/files', 'GET', '401'],
    ['/api', 'GET', '401'],
  ])('anonymous API call %s %s -> %s', (url, method, expected) => {
    expect(decide(anonymous, url, method)).toBe(expected);
  });

  it('never redirects API calls of signed-in users', () => {
    for (const visitor of [newcomer, member, unknown]) {
      expect(decide(visitor, '/api/projects', 'POST')).toBe('next');
    }
  });
});

it('looks the username up only where it matters', () => {
  expect(['/api/projects', '/auth/callback', '/login'].map(needsUsernameLookup)).toEqual([false, false, false]);
  expect(['/', '/projects', '/profile/setup', '/apis'].map(needsUsernameLookup)).toEqual([true, true, true, true]);
});
