// Reads of commit history. `seq` is the only ordering of history, never committed_at.
import 'server-only';

import type { FileChange } from '@/types';
import { getBlobContents, RepoError } from '@/utils/supabase/repo-files';
import { isUuid, type OpenRepo } from './access';
import type { UserCard } from './projects';

export interface CommitSummary {
  id: string;
  seq: number;
  message: string;
  committed_at: string;
  committer: UserCard;
}

export interface CommitDetail extends CommitSummary {
  parent_commit: { id: string; message: string } | null;
}

const COMMIT_COLUMNS =
  'id, seq, message, committed_at, parent_commit_id, committer:committer_id (id, name, avatar)';

function toSummary(row: any): CommitSummary {
  const { id, seq, message, committed_at, committer } = row;
  return {
    id,
    seq,
    message,
    committed_at,
    // Null once the committer's account has been deleted.
    committer: {
      id: committer?.id ?? '',
      name: committer?.name ?? 'Unknown',
      avatar: committer?.avatar ?? null,
    },
  };
}

/** One page of history, newest first. */
export async function getCommits(
  { supabase, access }: OpenRepo,
  page = 1,
  limit = 20
): Promise<{ commits: CommitSummary[]; total: number; page: number; limit: number }> {
  const offset = (page - 1) * limit;
  const [commits, count] = await Promise.all([
    supabase
      .from('commits')
      .select(COMMIT_COLUMNS)
      .eq('project_id', access.projectId)
      .order('seq', { ascending: false })
      .range(offset, offset + limit - 1),
    // Counted separately: asking for a count together with a range past the end is an error.
    supabase
      .from('commits')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', access.projectId),
  ]);
  const error = commits.error || count.error;
  if (error) throw new RepoError(error.message, 500);

  return { commits: (commits.data ?? []).map(toSummary), total: count.count ?? 0, page, limit };
}

/** One commit with its file changes, including the text before and after. */
export async function getCommit(
  { supabase, access }: OpenRepo,
  commitId: string
): Promise<{ commit: CommitDetail; changes: FileChange[] }> {
  if (!isUuid(commitId)) throw new RepoError('Commit not found', 404);

  const { data: row, error } = await supabase
    .from('commits')
    .select(COMMIT_COLUMNS)
    .eq('id', commitId)
    .eq('project_id', access.projectId)
    .maybeSingle();
  if (error) throw new RepoError(error.message, 500);
  if (!row) throw new RepoError('Commit not found', 404);

  const [parent, changes] = await Promise.all([
    row.parent_commit_id
      ? supabase
          .from('commits')
          .select('id, message')
          .eq('id', row.parent_commit_id)
          .eq('project_id', access.projectId)
          .maybeSingle()
      : { data: null, error: null },
    supabase
      .from('file_changes')
      .select(
        'id, commit_id, file_id, change_type, old_path, new_path, old_blob_sha, new_blob_sha, additions, deletions, created_at'
      )
      .eq('commit_id', commitId),
  ]);
  const loadError = parent.error || changes.error;
  if (loadError) throw new RepoError(loadError.message, 500);

  const rows = changes.data ?? [];
  // A pure rename has the same text on both sides and shows no diff.
  const shas = rows
    .filter((change) => change.old_blob_sha !== change.new_blob_sha)
    .flatMap((change) => [change.old_blob_sha, change.new_blob_sha]);
  const contents = await getBlobContents(supabase, access.projectId, shas);

  const pathOf = (change: { new_path: string | null; old_path: string | null }) =>
    change.new_path ?? change.old_path ?? '';
  return {
    commit: { ...toSummary(row), parent_commit: parent.data },
    changes: rows
      .sort((a, b) => pathOf(a).localeCompare(pathOf(b)))
      .map(({ old_blob_sha, new_blob_sha, ...change }) => ({
        ...change,
        old_content: contents.get(old_blob_sha),
        new_content: contents.get(new_blob_sha),
      })) as FileChange[],
  };
}
