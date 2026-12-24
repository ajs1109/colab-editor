import { describe, expect, it } from 'vitest';
import type { File as RepoFile } from '@/types/project';
import { activityByPath, draftText, listNames, loadDrafts, type Person, whoEdits } from './activity';

const person = (name: string): Person => ({ id: `id-${name}`, name, avatar: null });
const [ada, bob, cy, dee] = ['ada', 'bob', 'cy', 'dee'].map(person);
const entry = (path: string, type: 'file' | 'dir' = 'file') => ({ path, type }) as RepoFile;
const files = [entry('src', 'dir'), entry('a.ts'), entry('src/b.ts')];

describe('whoEdits', () => {
  it('believes only people who can write, and only files that exist', () => {
    const claims = [
      { userId: bob.id, path: 'src/b.ts' }, { userId: ada.id, path: 'a.ts' }, { userId: 'stranger', path: 'a.ts' },
      { userId: ada.id, path: 'gone.ts' }, { userId: ada.id, path: 'src' },
    ];
    expect(whoEdits(claims, [ada, bob], files)).toEqual([
      { person: ada, path: 'a.ts' }, { person: bob, path: 'src/b.ts' },
    ]);
  });
});

describe('activityByPath', () => {
  it('counts for the file and all folders around it, each person once', () => {
    const activity = activityByPath(
      [{ person: ada, path: 'src/lib/a.ts' }, { person: ada, path: 'src/b.ts' }],
      [{ path: 'src/lib/a.ts', editors: [ada, bob] }, { path: 'README.md', editors: [] }]
    );
    expect(Object.fromEntries(activity)).toEqual({
      'README.md': { editing: [], hasDraft: true, draftBy: [] },
      src: { editing: [ada], hasDraft: true, draftBy: [ada, bob] },
      'src/lib': { editing: [ada], hasDraft: true, draftBy: [ada, bob] },
      'src/lib/a.ts': { editing: [ada], hasDraft: true, draftBy: [ada, bob] },
      'src/b.ts': { editing: [ada], hasDraft: false, draftBy: [] },
    });
  });
});

it('names people', () => {
  expect([[], [ada], [ada, bob], [ada, bob, cy], [ada, bob, cy, dee]].map(listNames)).toEqual([
    '', 'ada', 'ada and bob', 'ada, bob and cy', 'ada, bob and 2 others',
  ]);
  expect(draftText({ editing: [], hasDraft: true, draftBy: [] })).toBe('Uncommitted changes');
});

it('loadDrafts reads the rows, and throws if it cannot', async () => {
  const rpc = async () => ({ data: [{ path: 'a', updated_at: '', editors: [{ ...ada, name: null }] }, { path: 'b', editors: null }], error: null });
  expect(await loadDrafts({ rpc } as any, 'p')).toEqual([
    { path: 'a', editors: [{ ...ada, name: 'Someone' }] }, { path: 'b', editors: [] },
  ]);
  await expect(loadDrafts({ rpc: async () => ({ data: null, error: { message: 'no' } }) } as any, 'p')).rejects.toThrow('no');
});
