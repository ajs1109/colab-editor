import { describe, expect, it } from 'vitest';
import { fuzzyIndex, fuzzySearch } from './fuzzy';

const search = (paths: string[], query: string) => fuzzySearch(fuzzyIndex(paths), query).matches.map(({ path }) => path);
/** The path with the matched characters in brackets. */
const marked = (path: string, query: string) => {
  const [match] = fuzzySearch(fuzzyIndex([path]), query).matches;
  return match && Array.from({ length: path.length }, (_, i) => (match.positions.includes(i) ? `[${path[i]}]` : path[i])).join('');
};

describe('fuzzySearch', () => {
  it('finds the characters in order, in any case', () => {
    expect(search(['src/RepoHeader.tsx', 'README.md'], 'rhead')).toEqual(['src/RepoHeader.tsx']);
    expect(search(['README.md'], 'mdreadme')).toEqual([]);
  });

  it.each([
    ['the file name before the folder', 'button', ['src/ui/my-button.ts', 'button/index.ts']],
    ['even if it is scattered in the name', 'abc', ['x/a-b-c.ts', 'abc/x.ts']],
    ['the whole name before the start of a longer one', 'page', ['app/deep/down/page.tsx', 'pages.ts']],
    ['the start of the name before the middle', 'repo', ['a/b/c/repo-client.ts', 'my-repo.ts']],
    ['consecutive characters before scattered ones', 'user', ['src/xuser.ts', 'src/xuxsxexr.ts']],
    ['starts of words before other places', 'fe', ['FileExplorer.tsx', 'xfxe.ts', ]],
    ['words after a dash before other places', 'rc', ['repo-client.ts', 'raced.ts']],
    ['the shorter path among equals', 'index', ['a/index.ts', 'a/b/index.ts']],
    ['the alphabet when all else is equal', 'index', ['a/index.ts', 'b/index.ts']],
    ['the same upper and lower case', 'README', ['b/README', 'a/readme']],
  ])('prefers %s', (_label, query, expected) => {
    expect(search(expected, query)).toEqual(expected);
    expect(search([...expected].reverse(), query)).toEqual(expected);
  });

  it('matches folders with a slash, and several words in any order', () => {
    const paths = ['src/server/users.ts', 'src/utils/users.ts', 'src/server/access.ts'];
    expect(search(paths, 'server/us')).toEqual(['src/server/users.ts']);
    expect(search(paths, 'users server')).toEqual(['src/server/users.ts']);
    expect(search(['docs/my notes.txt'], 'my notes')).toEqual(['docs/my notes.txt']);
  });

  it('says which characters matched, choosing the best place', () => {
    expect(marked('src/server/access.ts', 'acc')).toBe('src/server/[a][c][c]ess.ts');
    expect(marked('FileExplorer.tsx', 'fex')).toBe('[F]ile[E][x]plorer.tsx');
    expect(marked('a_long_name_long.ts', 'name')).toBe('a_long_[n][a][m][e]_long.ts');
    // Lower-casing this letter makes the string longer.
    expect(marked('İİ/abc', 'b')).toBe('İİ/a[b]c');
  });

  it('lists everything for an empty query, up to the limit', () => {
    const index = fuzzyIndex(['b', 'a', 'c']);
    expect(fuzzySearch(index, '  ', 2)).toEqual({
      matches: [{ path: 'b', positions: [] }, { path: 'a', positions: [] }],
      total: 3,
    });
    expect(fuzzySearch(index, 'x')).toEqual({ matches: [], total: 0 });
    expect(fuzzySearch(fuzzyIndex([]), 'x').total).toBe(0);
  });

  it('survives special characters and very long input', () => {
    expect(search(['a(b)[c]*.ts'], '(b)[*')).toEqual(['a(b)[c]*.ts']);
    expect(search(['a'.repeat(1000)], 'a'.repeat(5000))).toHaveLength(1);
  });
});
