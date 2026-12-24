import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { updateSession } from './middleware';

vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn() }));

let user: { id: string } | null;
let profile: { name: string | null } | null;

beforeEach(() => {
  user = { id: 'u1' };
  profile = { name: 'ada' };
  // Every request refreshes the session, as when the access token has expired.
  vi.mocked(createServerClient).mockImplementation(((_url: string, _key: string, options: any) => ({
    auth: {
      getUser: async () => {
        options.cookies.setAll(
          [{ name: 'sb-token', value: 'fresh', options: { path: '/', httpOnly: true } }],
          { 'Cache-Control': 'private, no-store' }
        );
        return { data: { user } };
      },
    },
    from: () => {
      const query: any = { select: () => query, eq: () => query };
      query.maybeSingle = async () => ({ data: profile, error: null });
      return query;
    },
  })) as any);
});

const visit = (path: string, method = 'GET') =>
  updateSession(new NextRequest(`http://localhost${path}`, { method, headers: { cookie: 'sb-token=old' } }));

function expectFreshSession(response: Response) {
  expect(response.headers.get('set-cookie')).toContain('sb-token=fresh');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
}

it('keeps the refreshed session when letting a request through', async () => {
  const response = await visit('/projects');
  expect(response.headers.get('location')).toBeNull();
  expectFreshSession(response);
  // The page itself has to see the new cookie as well.
  expect(response.headers.get('x-middleware-request-cookie')).toContain('sb-token=fresh');
});

it('keeps it on redirects', async () => {
  const response = await visit('/login?next=/ada/repo&other=1');
  expect(response.headers.get('location')).toBe('http://localhost/ada/repo');
  expectFreshSession(response);
});

it('keeps it on a JSON 401', async () => {
  user = null;
  const response = await visit('/api/projects', 'POST');
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: 'You must be signed in' });
  expectFreshSession(response);
});

it('treats a missing profile row as having no username', async () => {
  profile = null;
  const response = await visit('/ada/repo?a=1');
  expect(response.headers.get('location')).toBe(
    `http://localhost/profile/setup?next=${encodeURIComponent('/ada/repo?a=1')}`
  );
});

it('tells the page its path, whatever the client claims', async () => {
  const response = await updateSession(
    new NextRequest('http://localhost/ada/repo/commits?page=2', { headers: { 'x-request-path': '/evil' } })
  );
  expect(response.headers.get('x-middleware-request-x-request-path')).toBe('/ada/repo/commits?page=2');
});
