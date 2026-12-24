// The files of a repository as a tree. Pure, so that it can be tested; FileTree draws it.

export interface TreeEntry {
  path: string;
  type: 'file' | 'dir';
}

/** The children of each folder, sorted. '' is the top. */
export type Tree = Map<string, TreeEntry[]>;

/** A line of the tree as it is shown, with what the ARIA tree pattern needs to know about it. */
export interface TreeRow extends TreeEntry {
  name: string;
  level: number;
  position: number;
  siblings: number;
  isOpen: boolean;
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** The folders that `path` is in, outermost first. */
export function foldersAbove(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Where `path` is after `from` was renamed to `to`. */
export const moved = (path: string, from: string, to: string) =>
  isWithin(path, from) ? to + path.slice(from.length) : path;

const { compare } = new Intl.Collator();
const inOrder = (a: TreeEntry, b: TreeEntry) =>
  a.type === b.type ? compare(nameOf(a.path), nameOf(b.path)) : a.type === 'dir' ? -1 : 1;

export function buildTree(entries: Iterable<TreeEntry>): Tree {
  const tree: Tree = new Map([['', []]]);
  const seen = new Set<string>();
  const add = (entry: TreeEntry) => {
    if (seen.has(entry.path)) return;
    seen.add(entry.path);
    const parent = folderOf(entry.path);
    // Old repositories have files in folders that are not entries themselves.
    if (parent) add({ path: parent, type: 'dir' });
    if (entry.type === 'dir' && !tree.has(entry.path)) tree.set(entry.path, []);
    const siblings = tree.get(parent);
    if (siblings) siblings.push(entry);
    else tree.set(parent, [entry]);
  };
  for (const { path, type } of entries) add({ path, type });
  tree.forEach((children) => children.sort(inOrder));
  return tree;
}

/** The rows from top to bottom, with the contents of the folders in `open`. */
export function visibleRows(tree: Tree, open: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const addAll = (folder: string, level: number) => {
    const children = tree.get(folder) ?? [];
    children.forEach((entry, i) => {
      const isOpen = entry.type === 'dir' && open.has(entry.path);
      rows.push({ ...entry, name: nameOf(entry.path), level, position: i + 1, siblings: children.length, isOpen });
      if (isOpen) addAll(entry.path, level + 1);
    });
  };
  addAll('', 1);
  return rows;
}

/** The next row, after `from` and around the end, whose name starts with what was typed. */
export function findByTyping(rows: TreeRow[], from: number, typed: string): number {
  const wanted = typed.toLowerCase();
  // While more is typed, the present row may still be the one. The same letter again goes on.
  const isRepeat = Array.from(wanted).every((letter) => letter === wanted[0]);
  const start = isRepeat ? from + 1 : from;
  const prefix = isRepeat ? wanted[0] : wanted;
  for (let i = 0; i < rows.length; i++) {
    const index = (start + i) % rows.length;
    if (rows[index].name.toLowerCase().startsWith(prefix)) return index;
  }
  return -1;
}

/**
 * How many rows further down the reader's place is after the rows have changed. `top` is the
 * index of the first visible row before; if it is gone, the next one that still exists counts.
 */
export function rowsShifted(before: TreeRow[], after: TreeRow[], top: number): number {
  const places = new Map(after.map(({ path }, i) => [path, i]));
  for (let i = top; i < before.length; i++) {
    const place = places.get(before[i].path);
    if (place !== undefined) return place - i;
  }
  return 0;
}
