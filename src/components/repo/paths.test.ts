import { describe, expect, it } from 'vitest';
import type { File as RepoFile } from '@/types/project';
import {
  childrenOf, commitsHref, editHref, findReadme, formatSize, locate, pathFromTreeUrl, pathHref, searchFiles,
} from './paths';

const repo = { owner: 'ada', name: 'my.site' };
const entry = (path: string, type: 'file' | 'dir' = 'file') =>
  ({ id: path, path, name: path.split('/').pop(), type, is_directory: type === 'dir' }) as RepoFile;
const files = [entry('src', 'dir'), entry('src/lib', 'dir'), entry('README.md'), entry('src/index.ts'), entry('src/lib/index.css')];
const paths = (list: RepoFile[]) => list.map((file) => file.path);

describe('URLs', () => {
  const odd = 'a b/100%/c&d#e?.md';

  it('encodes paths so that they can be read back', () => {
    const latest = new URL(pathHref(repo, odd), 'http://x');
    expect(latest.pathname).toBe('/ada/my.site');
    expect(latest.searchParams.get('path')).toBe(odd);

    const atCommit = new URL(pathHref(repo, odd, 'c1'), 'http://x');
    expect(atCommit.pathname).toMatch(/^\/ada\/my\.site\/tree\/c1\/a%20b\/100%25\//);
    expect(pathFromTreeUrl(atCommit.pathname)).toBe(odd);
    expect(editHref(repo, odd)).toBe('/ada/my.site/edit/a%20b/100%25/c%26d%23e%3F.md');
  });

  it('leaves out what is the default', () => {
    expect(pathHref(repo, '')).toBe('/ada/my.site');
    expect(pathHref(repo, '', 'c1')).toBe('/ada/my.site/tree/c1');
    expect(pathFromTreeUrl('/ada/my.site/tree/c1')).toBe('');
    expect(commitsHref(repo, { page: 1 })).toBe('/ada/my.site/commits');
    expect(commitsHref(repo, { page: 2, committer: 'bob' })).toBe('/ada/my.site/commits?committer=bob&page=2');
  });

  it('survives a malformed tree URL', () => {
    expect(pathFromTreeUrl('/ada/my.site/tree/c1/%E0%A4%A/x/')).toBe('%E0%A4%A/x');
  });
});

describe('files', () => {
  it('finds what a path points at', () => {
    expect(locate(files, '').kind).toBe('folder');
    expect(locate(files, 'src/lib').kind).toBe('folder');
    expect(locate(files, 'src/index.ts')).toMatchObject({ kind: 'file', file: { path: 'src/index.ts' } });
    expect(locate(files, 'src/inde').kind).toBe('missing');
    // Folders without a row of their own.
    expect(locate([entry('a/b.ts')], 'a').kind).toBe('folder');
  });

  it('lists only direct children', () => {
    expect(paths(childrenOf(files, ''))).toEqual(['src', 'README.md']);
    expect(paths(childrenOf(files, 'src'))).toEqual(['src/lib', 'src/index.ts']);
  });

  it('searches names first, then paths', () => {
    expect(paths(searchFiles(files, 'LIB'))).toEqual(['src/lib', 'src/lib/index.css']);
    expect(paths(searchFiles(files, 'src/index'))).toEqual(['src/index.ts']);
    expect(searchFiles(files, 'nope')).toEqual([]);
  });

  it('finds the README in any case, only at the top', () => {
    expect(findReadme(files)?.path).toBe('README.md');
    expect(findReadme([entry('ReadMe.MD')])?.path).toBe('ReadMe.MD');
    expect(findReadme([entry('readme.md'), entry('README.md')])?.path).toBe('README.md');
    expect(findReadme([entry('docs/README.md'), entry('readme.md', 'dir')])).toBeUndefined();
  });
});

it('formats sizes', () => {
  expect([0, 1023, 1536, 20_480, 1_048_576].map(formatSize)).toEqual(['0 B', '1023 B', '1.5 KB', '20 KB', '1.0 MB']);
});
