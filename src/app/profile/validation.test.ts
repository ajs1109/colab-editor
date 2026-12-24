import { describe, expect, it } from 'vitest';
import { profilePatchSchema, shownLinks, webUrl } from './validation';

const error = (patch: unknown) => profilePatchSchema.safeParse(patch).error?.issues[0].message;

describe('webUrl', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    [' example.com/a ', 'https://example.com/a'],
    ['example.com:8080/a', 'https://example.com:8080/a'],
    ['HTTP://Example.com/?q=1', 'http://example.com/?q=1'],
  ])('reads %j', (input, url) => expect(webUrl(input)).toBe(url));

  it.each([
    'javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'mailto:a@b.c',
    'ftp://example.com', 'https://github.com@evil.example', 'https://u:p@example.com', 'https://', 'a b', '',
    `https://example.com/${'a'.repeat(2048)}`, null, 5, {},
  ])('rejects %j', (input) => expect(webUrl(input)).toBeNull());
});

describe('profilePatchSchema', () => {
  it('accepts any part of a profile and tidies it', () => {
    expect(profilePatchSchema.parse({ name: ' Ada ' })).toEqual({ name: 'ada' });
    expect(profilePatchSchema.parse({ description: null, avatar: null })).toEqual({ description: null, avatar: null });
    expect(profilePatchSchema.parse({ description: ' hi ', links: [{ label: ' Blog ', url: 'ada.dev', id: 'x' }] })).toEqual({
      description: 'hi',
      links: [{ label: 'Blog', url: 'https://ada.dev/' }],
    });
  });

  it.each([
    [{}, /Nothing/],
    [[], /./],
    [null, /./],
    [{ email: 'a@b.c' }, /email/],
    [{ name: 'ada', id: 'someone-else' }, /id/],
    [{ name: 'a' }, /at least 3/],
    [{ name: 'a/b/c' }, /only contain/],
    [{ name: null }, /./],
    [{ description: 'x'.repeat(161) }, /160/],
    [{ description: 'a\0b' }, /unsupported/],
    [{ description: 'a\ud800b' }, /unsupported/],
    [{ links: 'https://x.io' }, /./],
    [{ links: Array(11).fill({ label: 'a', url: 'https://x.io' }) }, /10/],
    [{ links: [{ label: 'a'.repeat(51), url: 'https://x.io' }] }, /50/],
    [{ links: [{ label: ' ', url: 'https://x.io' }] }, /label/],
    [{ links: [{ label: 'a', url: 'javascript:alert(1)' }] }, /valid web address/],
    [{ links: [{ label: 'a', url: ' ' }] }, /Enter a web address/],
    [{ avatar: 5 }, /./],
  ])('rejects %j', (patch, message) => expect(error(patch)).toMatch(message));
});

it('shows only safe links from what is stored', () => {
  expect(shownLinks(null)).toEqual([]);
  expect(shownLinks('x')).toEqual([]);
  expect(
    shownLinks([null, 'x', { label: 'bad', url: 'javascript:alert(1)' }, { label: '', url: 'https://ada.dev/x' }, { label: 5, url: 'b.io' }])
  ).toEqual([
    { id: '3', label: 'ada.dev', url: 'https://ada.dev/x' },
    { id: '4', label: 'b.io', url: 'https://b.io/' },
  ]);
  expect(shownLinks(Array(50).fill({ label: 'a', url: 'https://x.io' }))).toHaveLength(10);
});
