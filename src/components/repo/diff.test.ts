import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { countChanges, type DiffRun, diffTexts, splitLines, toRows, toSections } from './diff';

const diff = (a: string, b: string) => diffTexts(splitLines(a), splitLines(b));
const show = (a: string, b: string) => {
  const [old, now] = [splitLines(a), splitLines(b)];
  return toRows(diffTexts(old, now)).map(({ type, oldLine, newLine }) =>
    type === 'del' ? `-${old.lines[oldLine!]}` : `${type === 'add' ? '+' : ' '}${now.lines[newLine!]}`
  );
};

/** Checks that the runs cover both files in order, and that "same" lines are the same. */
function expectValid(a: string[], b: string[], runs: DiffRun[]) {
  let [i, j] = [0, 0];
  for (const run of runs) {
    expect([run.oldStart, run.newStart]).toEqual([i, j]);
    if (run.type === 'same') {
      expect(a.slice(i, i + run.count)).toEqual(b.slice(j, j + run.count));
    }
    if (run.type !== 'add') i += run.count;
    if (run.type !== 'del') j += run.count;
  }
  expect([i, j]).toEqual([a.length, b.length]);
}

const plain = (lines: string[]) => ({ lines, endsWithNewline: true });

function shortestLength(a: string[], b: string[]): number {
  const table = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length; i >= 0; i--) {
    for (let j = b.length; j >= 0; j--) {
      if (i === a.length || j === b.length) table[i][j] = a.length - i + b.length - j;
      else table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] : 1 + Math.min(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table[0][0];
}

describe('diffTexts', () => {
  it('shows changed, added and removed lines', () => {
    expect(show('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([' a', '-b', '+B', ' c', '+d']);
    expect(show('', 'a\nb\n')).toEqual(['+a', '+b']);
    expect(show('a\n', '')).toEqual(['-a']);
    expect(show('a\n', 'a\n')).toEqual([' a']);
    expect(diff('', '')).toEqual([]);
  });

  it('notices when only the newline at the end changed', () => {
    expect(show('a\nb', 'a\nb\n')).toEqual([' a', '-b', '+b']);
    expect(show('a\nb', 'x\na\nb')).toEqual(['+x', ' a', ' b']);
    expect(show('a', 'a\nb')).toEqual(['-a', '+a', '+b']);
  });

  it('is a correct diff for any input', async () => {
    const lines = fc.array(fc.constantFrom('a', 'b', 'c', 'd', '1', '2', '3', '4', '5'), { maxLength: 40 });
    await fc.assert(fc.property(lines, lines, (a, b) => expectValid(a, b, diffTexts(plain(a), plain(b)))));
  });

  it('is the shortest one when no line is unique', async () => {
    // Every shared line at least twice, and different ends so that nothing is trimmed:
    // there are no anchors, and Myers' algorithm does all of it.
    const lines = fc.array(fc.constantFrom('a', 'b', 'c'), { maxLength: 25 });
    const wrap = (side: string, l: string[]) => [`<${side}`, 'a', 'b', 'c', ...l, 'a', 'b', 'c', `${side}>`];
    await fc.assert(
      fc.property(lines, lines, (x, y) => {
        const [a, b] = [wrap('old', x), wrap('new', y)];
        const runs = diffTexts(plain(a), plain(b));
        expectValid(a, b, runs);
        const { additions, deletions } = countChanges(runs);
        expect(additions + deletions).toBe(shortestLength(a, b));
      })
    );
  });

  it('copes with very large files', () => {
    const size = 300_000;
    const repeated = (n: number) => Array.from({ length: size }, (_, i) => String((i * n) % 7));
    const unique = Array.from({ length: size }, (_, i) => `line ${i}`);
    const cases = [
      [repeated(3), repeated(5)],
      [unique, unique.map((line, i) => (i % 3 ? line : `${line}!`))],
      [unique, [...unique].reverse()],
    ];
    for (const [a, b] of cases) {
      const runs = diffTexts(plain(a), plain(b));
      expect(runs.reduce((n, run) => n + (run.type === 'add' ? 0 : run.count), 0)).toBe(size);
      expect(runs.reduce((n, run) => n + (run.type === 'del' ? 0 : run.count), 0)).toBe(size);
    }
  }, 20_000);
});

describe('toSections', () => {
  const numbered = (edit: Record<number, string>, count = 30) =>
    Array.from({ length: count }, (_, i) => edit[i + 1] ?? String(i + 1)).join('\n') + '\n';
  const shape = (a: string, b: string) =>
    toSections(diff(a, b)).map((s) => (s.kind === 'gap' ? `gap ${s.run.oldStart + 1}+${s.run.count}` : toRows(s.runs).length));

  it('keeps three lines around changes and hides the rest', () => {
    expect(shape(numbered({}), numbered({ 10: 'x' }))).toEqual(['gap 1+6', 8, 'gap 14+17']);
  });

  it('joins changes that are close together', () => {
    expect(shape(numbered({}), numbered({ 10: 'x', 17: 'y' }))).toEqual(['gap 1+6', 16, 'gap 21+10']);
    expect(shape(numbered({}), numbered({ 10: 'x', 25: 'y' }))).toEqual(['gap 1+6', 8, 'gap 14+8', 10]);
  });

  it('does not hide one or two lines', () => {
    expect(shape(numbered({}, 6), numbered({ 6: 'x' }, 6))).toEqual([7]);
  });

  it('leaves out nothing', () => {
    const a = numbered({}, 200);
    const b = numbered({ 3: 'x', 90: 'y', 97: 'z', 199: '' }, 200);
    const runs = toSections(diff(a, b)).flatMap((s) => (s.kind === 'gap' ? [s.run] : s.runs));
    expectValid(splitLines(a).lines, splitLines(b).lines, runs);
  });
});

it('limits the number of rows', () => {
  expect(toRows([{ type: 'add', oldStart: 0, newStart: 4, count: 1_000_000 }], 2)).toEqual([
    { type: 'add', oldLine: null, newLine: 4 },
    { type: 'add', oldLine: null, newLine: 5 },
  ]);
});
