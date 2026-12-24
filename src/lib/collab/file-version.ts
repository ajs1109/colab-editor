// A committed version of a file, and the pure decisions about what to do when it changes.

import { CommitError } from '@/lib/repo-client';
import { sha256Hex } from './supabase-transport';
import { normalizeText } from './text';

/** What the shared text can't hold: Monaco and Yjs work with LF and without a BOM. */
export interface TextStyle {
  bom: boolean;
  /** The most common line ending, for new lines. LF in a file without any. */
  eol: string;
  /** The ending of each line, if they differ. */
  endings: string[] | null;
}

export interface FileVersion {
  /** The latest commit when this was read, which need not have changed this file. */
  commitId: string;
  /** Null for some old files. */
  blobSha: string | null;
  /** In the form of the shared text, so that the two can be compared. */
  text: string;
  style: TextStyle;
}

export function toFileVersion(content: string, blobSha: string | null, commitId: string): FileVersion {
  const endings = content.match(/\r\n?|\n/g) ?? [];
  const count = (ending: string) => endings.filter((other) => other === ending).length;
  const eol = ['\n', '\r\n', '\r'].reduce((best, ending) => (count(ending) > count(best) ? ending : best));
  return {
    commitId,
    blobSha,
    text: normalizeText(content),
    style: { bom: content.startsWith('\uFEFF'), eol, endings: count(eol) < endings.length ? endings : null },
  };
}

/**
 * The text as it goes into a commit that changes `base`. Lines that stay keep their line ending,
 * so that saving a file with CRLF or mixed endings doesn't show up as a change of every line.
 */
export function toFileContent(text: string, base: Pick<FileVersion, 'text' | 'style'>): string {
  const { bom, eol, endings } = base.style;
  const start = bom ? '\uFEFF' : '';
  if (!endings) return start + (eol === '\n' ? text : text.replace(/\n/g, eol));

  const lines = text.split('\n');
  const origins = matchLines(base.text.split('\n'), lines);
  return start + lines.map((line, i) => (i < lines.length - 1 ? line + (endings[origins[i]] ?? eol) : line)).join('');
}

/** For each new line the old line it probably was, or -1. Not a minimal diff, but in order. */
function matchLines(before: string[], after: string[]): number[] {
  const shorter = Math.min(before.length, after.length);
  let same = 0;
  while (same < shorter && before[same] === after[same]) same++;
  let sameAtEnd = 0;
  while (sameAtEnd < shorter - same && before[before.length - 1 - sameAtEnd] === after[after.length - 1 - sameAtEnd]) sameAtEnd++;

  const places = new Map<string, number[]>();
  for (let i = before.length - sameAtEnd - 1; i >= same; i--) {
    const list = places.get(before[i]) ?? [];
    places.set(before[i], list);
    list.push(i); // the last one is the first in the file
  }
  let next = same;
  return after.map((line, i) => {
    if (i < same) return i;
    if (i >= after.length - sameAtEnd) return i - after.length + before.length;
    const list = places.get(line) ?? [];
    while (list.length && list[list.length - 1] < next) list.pop();
    const origin = list.pop();
    if (origin === undefined) return -1;
    next = origin + 1;
    return origin;
  });
}

export function committedVersion(commitId: string, content: string): FileVersion {
  return toFileVersion(content, sha256Hex(content), commitId);
}

/** The largest file that can be committed. */
export const MAX_FILE_BYTES = 1_048_576;

export const isTooLarge = ({ text }: FileVersion) =>
  text.length > MAX_FILE_BYTES || (text.length * 3 > MAX_FILE_BYTES && new TextEncoder().encode(text).length > MAX_FILE_BYTES);

export type CommitPlan =
  /** Only other files changed: commit again on top of `base`. */
  | { do: 'retry'; base: FileVersion }
  /**
   * This file changed too. If our live draft survived that, the change came out of the same
   * draft, so our text already contains it and `upstream` is simply the new base. If the draft
   * ended, the change was made elsewhere, and the user has to choose.
   */
  | { do: 'check-draft'; upstream: FileVersion | null }
  | { do: 'gone' }
  | { do: 'stop'; message: string };

export const MAX_COMMIT_ATTEMPTS = 5;

/**
 * What to do after the server refused a commit. `upstream` is the file as it is now, null if it
 * no longer exists; it only matters after `stale_parent`.
 */
export function planAfterRefusal(
  error: unknown,
  { base, upstream, attempt }: { base: FileVersion; upstream: FileVersion | null; attempt: number }
): CommitPlan {
  const message = error instanceof Error ? error.message : 'Could not save the file';
  const code = error instanceof CommitError ? error.code : undefined;
  if (code === 'live_edits') {
    const { paths } = error as CommitError;
    return { do: 'stop', message: paths.length ? `${message} (${paths.join(', ')})` : message };
  }
  if (code !== 'stale_parent' && code !== 'stale_generation') return { do: 'stop', message };
  if (attempt + 1 >= MAX_COMMIT_ATTEMPTS) {
    return { do: 'stop', message: 'Others are committing at the same time. Try again in a moment.' };
  }
  if (code === 'stale_generation') return { do: 'check-draft', upstream: null };
  if (!upstream) return { do: 'gone' };
  if (upstream.blobSha === base.blobSha) return { do: 'retry', base: { ...base, commitId: upstream.commitId } };
  return { do: 'check-draft', upstream };
}
