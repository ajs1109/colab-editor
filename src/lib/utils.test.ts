import { describe, expect, it } from 'vitest';
import { safeRedirectPath } from './utils';

describe('safeRedirectPath', () => {
  it('allows same-origin relative paths', () => {
    expect(safeRedirectPath('/a/b')).toBe('/a/b');
    expect(safeRedirectPath('/a/b?next=//x#y')).toBe('/a/b?next=//x#y');
  });

  it.each([null, undefined, '', 'https://x', '//evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', '/a\\b', '/.//evil.com', '/x/..//evil.com/a', '/%2e//evil.com', '/%2E%2e//evil.com'])('rejects %j', (next) => {
    expect(safeRedirectPath(next)).toBe('/projects');
  });

  it('uses the given fallback', () => {
    expect(safeRedirectPath('//evil.com', '/home')).toBe('/home');
  });
});
