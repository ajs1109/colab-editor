import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { avatarFileError, avatarSrc, initial, newAvatarPath, ownAvatarFile } from './avatar';

const USER = '00000000-0000-4000-8000-000000000001';

beforeEach(() => vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://ref.supabase.co'));
afterEach(() => vi.unstubAllEnvs());

it('accepts small PNG, JPEG and WebP files only', () => {
  const MB = 1024 * 1024;
  for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
    expect(avatarFileError({ type, size: 2 * MB })).toBeNull();
  }
  expect(avatarFileError({ type: 'image/png', size: 2 * MB + 1 })).toMatch(/2 MB/);
  expect(avatarFileError({ type: 'image/png', size: 0 })).toMatch(/empty/);
  for (const type of ['image/svg+xml', 'image/gif', 'text/html', '', 'toString']) {
    expect(avatarFileError({ type, size: 10 })).toMatch(/PNG/);
  }
});

it('makes paths that it recognises as the user’s own', () => {
  const path = newAvatarPath(USER, 'image/jpeg');
  expect(path).toMatch(/\.jpg$/);
  expect(ownAvatarFile(path, USER)).toBe(path.split('/')[1]);
  for (const bad of [
    path.replace(/1\//, '2/'), `/${path}`, `${path}/x`, `${USER}/../abcd1234.png`, `${USER}/abcd1234.svg`,
    `${USER}/abcd1234.png\n`, `${USER}`, `${USER}/`, `https://ref.supabase.co/${path}`, '',
  ]) {
    expect(ownAvatarFile(bad, USER)).toBeNull();
  }
});

it('shows only what next/image may load', () => {
  // The list has to be the one in next.config.js: any other host crashes the page.
  const config = createRequire(import.meta.url)('../../next.config.js');
  const hosts = config.images.remotePatterns.map((pattern: { hostname: string }) => pattern.hostname);
  expect(hosts).toContain('ref.supabase.co');
  for (const host of hosts) expect(avatarSrc(`https://${host}/a.png`)).toBe(`https://${host}/a.png`);

  for (const url of [
    null, undefined, '', 'nonsense', '/a.png', 'http://ref.supabase.co/a.png', 'https://evil.example/a.png',
    'https://ref.supabase.co.evil.example/a.png', 'javascript:alert(1)', 'data:image/png;base64,AA',
  ]) {
    expect(avatarSrc(url)).toBeNull();
  }
});

it('falls back to an initial', () => {
  expect([initial('ada'), initial(' 😀x'), initial(''), initial(null)]).toEqual(['A', '😀', '?', '?']);
});
