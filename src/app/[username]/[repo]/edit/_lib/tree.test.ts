import { describe, expect, it } from 'vitest';
import { type TreeEntry, buildTree, findByTyping, folderOf, foldersAbove, isWithin, moved, rowsShifted, visibleRows } from './tree';

const file = (path: string): TreeEntry => ({ path, type: 'file' });
const dir = (path: string): TreeEntry => ({ path, type: 'dir' });
const rowsOf = (entries: TreeEntry[], ...open: string[]) => visibleRows(buildTree(entries), new Set(open));
const paths = (entries: TreeEntry[], ...open: string[]) => rowsOf(entries, ...open).map(({ path }) => path);

describe('the tree', () => {
  it('has folders first, then files, each by name', () => {
    expect(paths([file('b'), file('a'), dir('z'), dir('y'), file('z/1')])).toEqual(['y', 'z', 'a', 'b']);
  });

  it('shows what is in open folders only, also if a closed one is in between', () => {
    const entries = [dir('a'), dir('a/b'), file('a/b/c'), file('d')];
    expect(paths(entries, 'a/b')).toEqual(['a', 'd']);
    expect(paths(entries, 'a', 'a/b')).toEqual(['a', 'a/b', 'a/b/c', 'd']);
  });

  it('adds folders that are not in the list themselves', () => {
    expect(paths([file('a/b/c'), dir('a/b')], 'a', 'a/b')).toEqual(['a', 'a/b', 'a/b/c']);
  });

  it('knows the place of each row', () => {
    const [, second, third] = rowsOf([file('a/x'), file('a/y'), file('b')], 'a');
    expect(second).toMatchObject({ name: 'x', level: 2, position: 1, siblings: 2, isOpen: false });
    expect(third).toMatchObject({ name: 'y', level: 2, position: 2, siblings: 2 });
  });

  it('is quick with 5,000 files', () => {
    const entries = Array.from({ length: 5_000 }, (_, i) => file(`folder ${i % 50}/file ${i}`));
    const start = performance.now();
    expect(rowsOf(entries, ...entries.map(({ path }) => folderOf(path)))).toHaveLength(5_050);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

it('works out paths', () => {
  expect(foldersAbove('a/b/c')).toEqual(['a', 'a/b']);
  expect(foldersAbove('a')).toEqual([]);
  expect(isWithin('ab/c', 'a')).toBe(false);
  expect(moved('a/b/c', 'a/b', 'x')).toBe('x/c');
  expect(moved('a/b', 'a/b', 'x')).toBe('x');
  expect(moved('a/bc', 'a/b', 'x')).toBe('a/bc');
});

it('finds rows by typing', () => {
  const rows = rowsOf(['Alpha', 'ant', 'bee', 'bear'].map(file)); // Alpha, ant, bear, bee
  expect(findByTyping(rows, 0, 'a')).toBe(1);
  expect(findByTyping(rows, 1, 'a')).toBe(0);
  expect(findByTyping(rows, 1, 'aa')).toBe(0); // the letter again: the next one
  expect(findByTyping(rows, 2, 'be')).toBe(2); // still fits
  expect(findByTyping(rows, 2, 'bee')).toBe(3);
  expect(findByTyping(rows, 0, 'x')).toBe(-1);
});

it('keeps the place of the reader', () => {
  const before = rowsOf(['c', 'd', 'e'].map(file));
  expect(rowsShifted(before, rowsOf(['a', 'b', 'c', 'd', 'e'].map(file)), 1)).toBe(2);
  expect(rowsShifted(before, rowsOf(['c', 'd', 'e', 'f'].map(file)), 1)).toBe(0);
  // The first visible row is gone, so the next one takes its place.
  expect(rowsShifted(before, rowsOf(['c', 'e'].map(file)), 1)).toBe(-1);
  expect(rowsShifted(before, [], 1)).toBe(0);
});
