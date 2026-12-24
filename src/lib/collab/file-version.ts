// A committed version of a file, and the pure decisions about what to do when it changes.

import { CommitError } from '@/lib/repo-client';
import { sha256Hex } from './supabase-transport';
import { normalizeText } from './text';

/** What the shared text can't hold: Monaco and Yjs work with LF and without a BOM. */
export interface TextStyle {
  bom: boolean;
  crlf: boolean;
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
  const lines = content.split('\n').length - 1;
  const crlf = content.split('\r\n').length - 1;
  return {
    commitId,
    blobSha,
    text: normalizeText(content),
    // Mixed line endings become what most lines have.
    style: { bom: content.startsWith('\uFEFF'), crlf: crlf > lines / 2 },
  };
}

/** The text as it goes into a commit, so that saving doesn't change every line of a CRLF file. */
export function toFileContent(text: string, { bom, crlf }: TextStyle): string {
  return (bom ? '\uFEFF' : '') + (crlf ? text.replace(/\n/g, '\r\n') : text);
}

export const committedVersion = (commitId: string, text: string, style: TextStyle): FileVersion => ({
  commitId,
  text,
  style,
  blobSha: sha256Hex(toFileContent(text, style)),
});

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
