// Fuzzy search in file paths: which ones contain the characters of a query in order, and
// which of those are most likely meant. No React in here; see FileFinder for the dialog.

export interface FuzzyMatch {
  path: string;
  /** Positions in `path` of the characters that matched, ascending. */
  positions: number[];
}

/** Paths prepared once, so that a search on every key press stays fast. */
export type FuzzyIndex = Entry[];

interface Entry {
  path: string;
  lower: string;
  /** Where the file name starts. */
  name: number;
}

// Points. Only their proportions matter.
const MATCH = 1;
const SAME_CASE = 0.5;
const SEGMENT_START = 8;
const WORD_START = 6;
const CONSECUTIVE = 7;
const GAP = -2;
const LONGER_GAP = -0.05; // for each character
// More than any number of the points above: a match in the file name beats one in the folders.
const IN_NAME = 10_000;
const NAME_IS_QUERY = 300;
const NAME_STARTS_WITH_QUERY = 100;

export const MAX_QUERY_LENGTH = 100;

// By character: lower-casing a whole string can change its length ("İ"), and then the
// positions would be off.
const foldCase = (text: string) => {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  return Array.from({ length: text.length }, (_, i) => {
    const char = text[i].toLowerCase();
    return char.length === 1 ? char : text[i];
  }).join('');
};

export const fuzzyIndex = (paths: string[]): FuzzyIndex =>
  paths.map((path) => ({ path, lower: foldCase(path), name: path.lastIndexOf('/') + 1 }));

function isSubsequence(query: string, text: string, from: number): boolean {
  let at = from - 1;
  for (let i = 0; i < query.length; i++) {
    at = text.indexOf(query[i], at + 1);
    if (at < 0) return false;
  }
  return true;
}

const isUpper = (char: string) => char !== char.toLowerCase();
const isDigit = (char: string) => char >= '0' && char <= '9';

/** What a match at this place is worth, apart from its neighbours. */
function placeBonus(path: string, at: number): number {
  if (at === 0 || path[at - 1] === '/') return SEGMENT_START;
  const [before, char] = [path[at - 1], path[at]];
  if (/[-_. ]/.test(before)) return WORD_START;
  if ((isUpper(char) && !isUpper(before)) || (isDigit(char) && !isDigit(before))) return WORD_START;
  return 0;
}

/**
 * The best way to find `term` in the path from `from` on. It has to be a subsequence. The
 * positions are only collected if there is an array for them, because that takes more memory.
 */
function bestScore(term: string, lowerTerm: string, entry: Entry, from: number, positions?: Set<number>): number {
  const { path, lower } = entry;
  const length = path.length - from;
  // previous[j]: the best score with the last character so far matched at from + j
  let previous = new Float64Array(length).fill(-Infinity);
  let current = new Float64Array(length);
  // For each character and place, where the character before it was matched
  const cameFrom = positions && new Int32Array(length * term.length).fill(-1);

  for (let i = 0; i < term.length; i++) {
    let gapped = -Infinity; // the best earlier match that isn't right before j
    let gappedAt = -1;
    for (let j = 0; j < length; j++) {
      if (i > 0 && j > 1) {
        gapped += LONGER_GAP;
        if (previous[j - 2] + GAP > gapped) {
          gapped = previous[j - 2] + GAP;
          gappedAt = j - 2;
        }
      }
      if (lower[from + j] !== lowerTerm[i]) {
        current[j] = -Infinity;
        continue;
      }
      const consecutive = i > 0 && j > 0 ? previous[j - 1] + CONSECUTIVE : -Infinity;
      const before = i === 0 ? 0 : Math.max(consecutive, gapped);
      current[j] =
        before + MATCH + (path[from + j] === term[i] ? SAME_CASE : 0) + placeBonus(path, from + j);
      if (cameFrom && i > 0) cameFrom[i * length + j] = consecutive >= gapped ? j - 1 : gappedAt;
    }
    [previous, current] = [current, previous];
  }

  let best = 0;
  for (let j = 1; j < length; j++) if (previous[j] > previous[best]) best = j;
  if (positions && cameFrom) {
    for (let i = term.length - 1, j = best; i >= 0; j = cameFrom[i * length + j], i--) positions.add(from + j);
  }
  return previous[best];
}

function scoreTerm(term: string, lowerTerm: string, entry: Entry, positions?: Set<number>): number | null {
  if (isSubsequence(lowerTerm, entry.lower, entry.name)) {
    const name = entry.lower.slice(entry.name);
    const isWhole = name === lowerTerm || name.replace(/(?!^)\.[^.]*$/, '') === lowerTerm;
    return (
      IN_NAME +
      (isWhole ? NAME_IS_QUERY : name.startsWith(lowerTerm) ? NAME_STARTS_WITH_QUERY : 0) +
      bestScore(term, lowerTerm, entry, entry.name, positions)
    );
  }
  return isSubsequence(lowerTerm, entry.lower, 0) ? bestScore(term, lowerTerm, entry, 0, positions) : null;
}

/**
 * The `limit` best matches, best first, and how many there are in all. Words separated by
 * spaces are looked for one by one, in any order. An empty query matches everything.
 */
export function fuzzySearch(index: FuzzyIndex, query: string, limit = 50): { matches: FuzzyMatch[]; total: number } {
  const terms = query.slice(0, MAX_QUERY_LENGTH).split(/\s+/).filter(Boolean);
  if (!terms.length) {
    return { matches: index.slice(0, limit).map(({ path }) => ({ path, positions: [] })), total: index.length };
  }
  const lowerTerms = terms.map(foldCase);

  const found: { entry: Entry; score: number }[] = [];
  for (const entry of index) {
    let score = 0;
    for (let i = 0; i < terms.length; i++) {
      const points = scoreTerm(terms[i], lowerTerms[i], entry);
      if (points === null) {
        score = -Infinity;
        break;
      }
      score += points;
    }
    if (score > -Infinity) found.push({ entry, score });
  }
  // Among equals the shorter path, then alphabetical.
  found.sort(
    (a, b) =>
      b.score - a.score ||
      a.entry.path.length - b.entry.path.length ||
      (a.entry.path < b.entry.path ? -1 : a.entry.path > b.entry.path ? 1 : 0)
  );

  return {
    total: found.length,
    matches: found.slice(0, limit).map(({ entry }) => {
      const positions = new Set<number>();
      terms.forEach((term, i) => scoreTerm(term, lowerTerms[i], entry, positions));
      return { path: entry.path, positions: Array.from(positions).sort((a, b) => a - b) };
    }),
  };
}
