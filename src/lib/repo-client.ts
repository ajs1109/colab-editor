// Browser-side helper for the commit API.
import type { CommitConflict, CommittedDraft, RepoChange } from '@/utils/supabase/repo-files';

export type { CommitConflict, CommittedDraft, RepoChange };

export interface CommitOptions {
  /** The commit the changes were made on. If it isn't the latest any more, the commit is refused. */
  baseCommitId?: string;
  /** The live drafts whose text is in this commit, and up to which log entry. */
  docs?: CommittedDraft[];
  /** Commit even if live edits by others get lost. */
  force?: boolean;
}

/** The server refused the commit. `message` can be shown to the user. */
export class CommitError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Set for the conflicts (status 409) that the user can do something about. */
    readonly code?: CommitConflict,
    /** The files concerned, for `live_edits` and `stale_generation`. */
    readonly paths: string[] = []
  ) {
    super(message);
    this.name = 'CommitError';
  }
}

/** Returns the id of the new commit. Throws a `CommitError` if the server refuses. */
export async function commitChanges(
  username: string,
  repo: string,
  message: string,
  changes: RepoChange[],
  { baseCommitId, docs, force }: CommitOptions = {}
): Promise<string> {
  const response = await fetch(
    `/api/repo/${encodeURIComponent(username)}/${encodeURIComponent(repo)}/commits`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, changes, baseCommitId, docs, force }),
    }
  );
  const data = (await response.json().catch(() => null)) ?? {};
  if (!response.ok) {
    throw new CommitError(data.error || 'Failed to save changes', response.status, data.code, data.paths);
  }
  return data.commitId;
}
