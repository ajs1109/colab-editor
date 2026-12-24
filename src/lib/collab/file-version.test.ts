import { describe, expect, it } from 'vitest';
import { CommitError } from '@/lib/repo-client';
import { MAX_COMMIT_ATTEMPTS, committedVersion, isTooLarge, planAfterRefusal, toFileContent, toFileVersion } from './file-version';

const base = toFileVersion('one\n', 'blob1', 'c1');
const refused = (code?: 'stale_parent' | 'live_edits' | 'stale_generation', paths: string[] = []) =>
  new CommitError('refused', 409, code, paths);

describe('text and content', () => {
  it.each(['', 'a\nb', '\uFEFFa\r\nb\r\n', 'a\r\nb\r\n', '\uFEFF', 'a\r\nb\nc\rd', '\r\n\n\n\r\n'])('%j survives a round trip', (content) => {
    const base = toFileVersion(content, null, 'c');
    expect(base.text).not.toMatch(/[\r\uFEFF]/);
    expect(toFileContent(base.text, base)).toBe(content);
  });

  it('uses the most common line ending for new lines, and LF in a file without any', () => {
    const edit = (content: string, text: string) => toFileContent(text, toFileVersion(content, null, 'c'));
    expect(edit('a\r\nb', 'a\nb\nc')).toBe('a\r\nb\r\nc');
    expect(edit('a', 'a\nb')).toBe('a\nb');
    expect(edit('', 'a\nb')).toBe('a\nb');
  });

  it('keeps mixed line endings wherever a line is unchanged', () => {
    const base = toFileVersion('a\r\nb\nc\r\nd\ne\r\nf\n', null, 'c');
    expect(toFileContent('a\nb\nNEW\nd\ne\nf\n', base)).toBe('a\r\nb\nNEW\nd\ne\r\nf\n');
    expect(toFileContent('0\nb\nc\nd\n1\nf\n', base)).toMatch(/b\nc\r\nd\n1/);
    expect(toFileContent('', base)).toBe('');
  });

  it('hashes what is committed', () => {
    const bytes = 'b5bb9d8014a0f9b1d61e21e796d78dccdf1352f23cd32812f4850b878ae4944c'; // sha256 of "foo\n"
    expect(committedVersion('c', 'foo\n').blobSha).toBe(bytes);
    expect(committedVersion('c', 'foo\r\n').blobSha).not.toBe(bytes);
  });

  it('counts the limit in bytes', () => {
    const size = (text: string) => isTooLarge(toFileVersion(text, null, 'c'));
    expect(size('a'.repeat(1_048_576))).toBe(false);
    expect(size('a'.repeat(1_048_577))).toBe(true);
    expect(size('ä'.repeat(524_289))).toBe(true);
  });
});

describe('planAfterRefusal', () => {
  const plan = (error: unknown, upstream: typeof base | null = null, attempt = 0) =>
    planAfterRefusal(error, { base, upstream, attempt });

  it('commits again if only other files changed', () => {
    const upstream = { ...base, commitId: 'c2' };
    expect(plan(refused('stale_parent'), upstream)).toEqual({ do: 'retry', base: upstream });
  });

  it('never goes ahead by itself if this file changed', () => {
    const upstream = toFileVersion('two\n', 'blob2', 'c2');
    expect(plan(refused('stale_parent'), upstream)).toEqual({ do: 'check-draft', upstream });
    expect(plan(refused('stale_generation'))).toEqual({ do: 'check-draft', upstream: null });
  });

  it('notices that the file is gone', () => {
    expect(plan(refused('stale_parent'), null)).toEqual({ do: 'gone' });
  });

  it('gives up after some attempts', () => {
    expect(plan(refused('stale_parent'), base, MAX_COMMIT_ATTEMPTS - 1).do).toBe('stop');
  });

  it('shows every other error, with the files concerned', () => {
    expect(plan(refused('live_edits', ['b.ts', 'c.ts']))).toEqual({ do: 'stop', message: 'refused (b.ts, c.ts)' });
    expect(plan(new CommitError('too big', 413))).toEqual({ do: 'stop', message: 'too big' });
    expect(plan(new TypeError('Failed to fetch')).do).toBe('stop');
  });
});
