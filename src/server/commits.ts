// Reads of commit history. `seq` is the only ordering of history, never committed_at.
import 'server-only';

import { RepoError } from '@/utils/supabase/repo-files';
import { isUuid, type OpenRepo } from './access';
import type { UserCard } from './projects';

export interface CommitSummary {
  id: string;
  /** 1, 2, 3… per repository, without gaps. */
  seq: number;
  message: string;
  committed_at: string;
  committer: UserCard;
}

export interface CommitDetail extends CommitSummary {
  /** The commit before this one. */
  parent_commit: { id: string; message: string } | null;
}

/** What a commit did to one file. The text itself is loaded by path, when it is needed. */
export interface CommitChange {
  id: string;
  change_type: 'added' | 'modified' | 'deleted' | 'renamed';
  old_path: string | null;
  new_path: string | null;
  additions: number;
  deletions: number;
  /** True if only the path changed. */
  same_content: boolean;
  /** Bytes after the commit; 0 for a deleted file. */
  size: number;
}

const COMMIT_COLUMNS = 'id, seq, message, committed_at, committer:committer_id (id, name, avatar)';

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

/** One page of history, newest first; only commits by `committer`, a username, if given. */
export async function getCommits(
  { supabase, access }: OpenRepo,
  page = 1,
  limit = 20,
  committer?: string
): Promise<{ commits: CommitSummary[]; total: number; page: number; limit: number }> {
  let committerId: string | null = null;
  if (committer) {
    const { data, error } = await supabase
      .from('users')
      .select('id')
      .eq('name', committer.toLowerCase())
      .maybeSingle();
    if (error) throw new RepoError(error.message, 500);
    if (!data) return { commits: [], total: 0, page, limit };
    committerId = data.id;
  }

  const offset = (page - 1) * limit;
  let commitsQuery = supabase.from('commits').select(COMMIT_COLUMNS).eq('project_id', access.projectId);
  // Counted separately: asking for a count together with a range past the end is an error.
  let countQuery = supabase
    .from('commits')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', access.projectId);
  if (committerId) {
    commitsQuery = commitsQuery.eq('committer_id', committerId);
    countQuery = countQuery.eq('committer_id', committerId);
  }
  const [commits, count] = await Promise.all([
    commitsQuery.order('seq', { ascending: false }).range(offset, offset + limit - 1),
    countQuery,
  ]);
  const error = commits.error || count.error;
  if (error) throw new RepoError(error.message, 500);

  return { commits: (commits.data ?? []).map(toSummary), total: count.count ?? 0, page, limit };
}

/** One commit, without its changes. */
export async function getCommitSummary(
  { supabase, access }: OpenRepo,
  commitId: string
): Promise<CommitSummary> {
  if (!isUuid(commitId)) throw new RepoError('Commit not found', 404);

  const { data, error } = await supabase
    .from('commits')
    .select(COMMIT_COLUMNS)
    .eq('id', commitId)
    .eq('project_id', access.projectId)
    .maybeSingle();
  if (error) throw new RepoError(error.message, 500);
  if (!data) throw new RepoError('Commit not found', 404);
  return toSummary(data);
}

/** One commit and the files it changed, without their contents: those can be 500 × 1 MB. */
export async function getCommit(
  opened: OpenRepo,
  commitId: string
): Promise<{ commit: CommitDetail; changes: CommitChange[] }> {
  const commit = await getCommitSummary(opened, commitId);
  const { supabase, access } = opened;

  const [parent, changes] = await Promise.all([
    supabase
      .from('commits')
      .select('id, message')
      .eq('project_id', access.projectId)
      .eq('seq', commit.seq - 1)
      .maybeSingle(),
    supabase
      .from('file_changes')
      .select(
        'id, change_type, old_path, new_path, old_blob_sha, new_blob_sha, additions, deletions, file:file_id (size)'
      )
      .eq('commit_id', commit.id),
  ]);
  const error = parent.error || changes.error;
  if (error) throw new RepoError(error.message, 500);

  const pathOf = (change: { new_path: string | null; old_path: string | null }) =>
    change.new_path ?? change.old_path ?? '';
  return {
    commit: { ...commit, parent_commit: parent.data },
    changes: (changes.data ?? [])
      .sort((a, b) => pathOf(a).localeCompare(pathOf(b)))
      .map(({ old_blob_sha, new_blob_sha, file, ...change }) => ({
        ...change,
        additions: change.additions ?? 0,
        deletions: change.deletions ?? 0,
        same_content: old_blob_sha === new_blob_sha,
        size: (file as unknown as { size: number | null } | null)?.size ?? 0,
      })),
  };
}
