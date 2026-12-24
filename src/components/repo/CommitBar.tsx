import { History } from 'lucide-react';
import Link from 'next/link';
import { UserAvatar } from '@/components/Avatar';
import type { CommitSummary } from '@/server/commits';
import { splitMessage } from './history';
import { commitHref, commitsHref, type RepoRef, shortId } from './paths';
import { PersonLink } from './Person';
import { RelativeTime } from './RelativeTime';

/** The commit whose files are listed below it. */
export function CommitBar({ repo, commit }: { repo: RepoRef; commit: CommitSummary }) {
  const { title } = splitMessage(commit.message);
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
      <UserAvatar src={commit.committer.avatar} name={commit.committer.name} size={24} />
      <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-2">
        <PersonLink name={commit.committer.name} className="font-medium" />
        <Link
          href={commitHref(repo, commit.id)}
          className="block truncate text-muted-foreground hover:text-foreground hover:underline"
          title={title}
        >
          {title}
        </Link>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-x-3 text-xs text-muted-foreground sm:flex-row sm:items-center">
        <span>
          <Link href={commitHref(repo, commit.id)} className="font-mono hover:text-foreground hover:underline">
            {shortId(commit.id)}
          </Link>
          <span className="hidden sm:inline"> · </span>
          <span className="hidden sm:inline">
            <RelativeTime date={commit.committed_at} />
          </span>
        </span>
        <Link
          href={commitsHref(repo)}
          className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
        >
          <History className="h-3.5 w-3.5" aria-hidden />
          {/* Commits are numbered from 1 without gaps. */}
          {commit.seq.toLocaleString('en-US')} {commit.seq === 1 ? 'commit' : 'commits'}
        </Link>
      </div>
    </div>
  );
}
