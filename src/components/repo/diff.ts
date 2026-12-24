// Line diff for commit pages. Trims what both ends share, splits the rest at lines that
// occur exactly once on both sides (patience diff), and runs Myers' algorithm in between.
//
// Files can have a million lines, so the work is capped. Past the cap a region is shown
// as replaced as a whole: still a correct diff, just not the shortest.

export type RunType = 'same' | 'del' | 'add';

/** `count` lines of one type. Starts are 0-based positions in the old and the new file. */
export interface DiffRun {
  type: RunType;
  oldStart: number;
  newStart: number;
  count: number;
}

export type DiffSection =
  | { kind: 'hunk'; runs: DiffRun[] }
  /** Unchanged lines that are left out. */
  | { kind: 'gap'; run: DiffRun };

export interface DiffRow {
  type: RunType;
  /** 0-based line numbers; null on the side that doesn't have the line. */
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffText {
  lines: string[];
  endsWithNewline: boolean;
}

export function splitLines(text: string): DiffText {
  const lines = text.split('\n');
  const endsWithNewline = lines[lines.length - 1] === '';
  // What follows the last newline isn't a line.
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

const MAX_STEPS = 20_000_000;
const MAX_EDITS = 1500;
const MAX_DEPTH = 12;

export function diffTexts(oldText: DiffText, newText: DiffText): DiffRun[] {
  // Compare numbers instead of strings from here on.
  const ids = new Map<string, number>();
  const intern = ({ lines, endsWithNewline }: DiffText) =>
    Int32Array.from(lines, (line, i) => {
      // A last line without a newline differs from the same line with one. U+0000 can't
      // be in a stored file, so the marked line can't equal another.
      const key = i === lines.length - 1 && !endsWithNewline ? `${line}\0` : line;
      let id = ids.get(key);
      if (id === undefined) ids.set(key, (id = ids.size));
      return id;
    });
  const a = intern(oldText);
  const b = intern(newText);

  const runs: DiffRun[] = [];
  const emit = (type: RunType, oldStart: number, newStart: number, count: number) => {
    if (!count) return;
    const last = runs[runs.length - 1];
    if (last?.type === type) last.count += count;
    else runs.push({ type, oldStart, newStart, count });
  };
  const replace = (aLo: number, aHi: number, bLo: number, bHi: number) => {
    emit('del', aLo, bLo, aHi - aLo);
    emit('add', aHi, bLo, bHi - bLo);
  };

  let steps = 0;

  // Emits the shortest edit script, or returns false when that takes too much work.
  const myers = (aLo: number, aHi: number, bLo: number, bHi: number): boolean => {
    const n = aHi - aLo;
    const m = bHi - bLo;
    const max = Math.min(n + m, MAX_EDITS);
    const v = new Int32Array(2 * max + 3);
    const mid = max + 1;
    const trace: Int32Array[] = [];
    let found = false;
    for (let d = 0; d <= max && !found; d++) {
      trace.push(v.slice(mid - d - 1, mid + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
        while (x < n && x - k < m && a[aLo + x] === b[bLo + x - k]) {
          x++;
          steps++;
        }
        v[mid + k] = x;
        if (x >= n && x - k >= m) {
          found = true;
          break;
        }
      }
      steps += d;
      if (steps > MAX_STEPS) break;
    }
    if (!found) return false;

    // Walk back from the end, then emit in order.
    const edits: [RunType, number, number, number][] = [];
    let x = n;
    let y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
      const at = (k: number) => trace[d][k + d + 1];
      const k = x - y;
      const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
      const prevX = d === 0 ? 0 : down ? at(k + 1) : at(k - 1);
      const prevY = d === 0 ? 0 : prevX - (down ? k + 1 : k - 1);
      const startX = d === 0 ? 0 : down ? prevX : prevX + 1;
      if (x > startX) edits.push(['same', startX, startX - k, x - startX]);
      if (d > 0) edits.push(down ? ['add', prevX, prevY, 1] : ['del', prevX, prevY, 1]);
      x = prevX;
      y = prevY;
    }
    for (const [type, oldStart, newStart, count] of edits.reverse()) {
      emit(type, aLo + oldStart, bLo + newStart, count);
    }
    return true;
  };

  const walk = (aLo: number, aHi: number, bLo: number, bHi: number, depth: number) => {
    let start = 0;
    while (aLo + start < aHi && bLo + start < bHi && a[aLo + start] === b[bLo + start]) start++;
    emit('same', aLo, bLo, start);
    aLo += start;
    bLo += start;
    let end = 0;
    while (aHi - end > aLo && bHi - end > bLo && a[aHi - end - 1] === b[bHi - end - 1]) end++;
    aHi -= end;
    bHi -= end;

    if (aLo === aHi || bLo === bHi) {
      replace(aLo, aHi, bLo, bHi);
    } else {
      const anchors = depth < MAX_DEPTH ? uniqueCommonLines(a, b, aLo, aHi, bLo, bHi) : [];
      if (anchors.length) {
        for (const [i, j] of anchors) {
          walk(aLo, i, bLo, j, depth + 1);
          emit('same', i, j, 1);
          aLo = i + 1;
          bLo = j + 1;
        }
        walk(aLo, aHi, bLo, bHi, depth + 1);
      } else if (steps > MAX_STEPS || !myers(aLo, aHi, bLo, bHi)) {
        replace(aLo, aHi, bLo, bHi);
      }
    }
    emit('same', aHi, bHi, end);
  };
  walk(0, a.length, 0, b.length, 0);
  return runs;
}

/** Pairs of lines that occur once on both sides, reduced to the longest run in order. */
function uniqueCommonLines(
  a: Int32Array, b: Int32Array, aLo: number, aHi: number, bLo: number, bHi: number
): [number, number][] {
  // Position of each line; -1 if it occurs more than once.
  const positions = (lines: Int32Array, lo: number, hi: number) => {
    const at = new Map<number, number>();
    for (let i = lo; i < hi; i++) at.set(lines[i], at.has(lines[i]) ? -1 : i);
    return at;
  };
  const inA = positions(a, aLo, aHi);
  const inB = positions(b, bLo, bHi);
  const pairs: [number, number][] = [];
  inA.forEach((i, line) => {
    const j = inB.get(line) ?? -1;
    if (i >= 0 && j >= 0) pairs.push([i, j]);
  });

  // Longest increasing subsequence of the positions in b; pairs are in the order of a.
  const tails: number[] = [];
  const previous = new Int32Array(pairs.length);
  pairs.forEach(([, j], index) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    previous[index] = lo ? tails[lo - 1] : -1;
    tails[lo] = index;
  });
  const result: [number, number][] = [];
  for (let index = tails.length ? tails[tails.length - 1] : -1; index >= 0; index = previous[index]) {
    result.push(pairs[index]);
  }
  return result.reverse();
}

/** Splits a diff into hunks with `context` unchanged lines around them, and the gaps between. */
export function toSections(runs: DiffRun[], context = 3): DiffSection[] {
  const sections: DiffSection[] = [];
  let hunk: DiffRun[] = [];
  const part = (run: DiffRun, from: number, count: number): DiffRun => ({
    ...run,
    oldStart: run.oldStart + from,
    newStart: run.newStart + from,
    count,
  });

  runs.forEach((run, index) => {
    if (run.type !== 'same') {
      hunk.push(run);
      return;
    }
    const head = index === 0 ? 0 : context;
    const tail = index === runs.length - 1 ? 0 : context;
    const hidden = run.count - head - tail;
    // Hiding a line or two takes as much space as showing them.
    if (hidden <= 2) {
      hunk.push(run);
      return;
    }
    if (head) hunk.push(part(run, 0, head));
    if (hunk.length) sections.push({ kind: 'hunk', runs: hunk });
    sections.push({ kind: 'gap', run: part(run, head, hidden) });
    hunk = tail ? [part(run, head + hidden, tail)] : [];
  });
  if (hunk.length) sections.push({ kind: 'hunk', runs: hunk });
  return sections;
}

export function countChanges(runs: DiffRun[]): { additions: number; deletions: number } {
  const count = (type: RunType) => runs.reduce((sum, run) => sum + (run.type === type ? run.count : 0), 0);
  return { additions: count('add'), deletions: count('del') };
}

/** The first `limit` rows of some runs. */
export function toRows(runs: DiffRun[], limit = Infinity): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const { type, oldStart, newStart, count } of runs) {
    for (let i = 0; i < count; i++) {
      if (rows.length >= limit) return rows;
      rows.push({
        type,
        oldLine: type === 'add' ? null : oldStart + i,
        newLine: type === 'del' ? null : newStart + i,
      });
    }
  }
  return rows;
}
