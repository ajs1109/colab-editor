import { FolderTree, GitCommitHorizontal } from 'lucide-react';
import Link from 'next/link';
import { UserAvatar } from '@/components/Avatar';
import { Button } from '@/components/ui/button';
import type { CommitChange, CommitDetail } from '@/server/commits';
import { DownloadZip } from './DownloadZip';
import FileChanges from './FileChanges';
import { splitMessage } from './history';
import { commitHref, pathHref, type RepoRef, shortId } from './paths';
import { PersonLink } from './Person';
import { RelativeTime } from './RelativeTime';

interface CommitDetailsProps {
  repo: RepoRef;
  commit: CommitDetail;
  changes: CommitChange[];
}

export function CommitDetails({ repo, commit, changes }: CommitDetailsProps) {
  const { title, body } = splitMessage(commit.message);
  const parent = commit.parent_commit;

  return (
    <div className="space-y-6">
      <section aria-label="Commit" className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:flex-nowrap">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold leading-snug [overflow-wrap:anywhere]">{title}</h2>
            {body && (
              <p className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {body}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button variant="outline" size="sm" className="shrink-0" asChild>
              <Link href={pathHref(repo, '', commit.id)}>
                <FolderTree className="mr-2 h-4 w-4" aria-hidden />
                Browse files
              </Link>
            </Button>
            <DownloadZip repo={repo} commitId={commit.id} variant="outline" size="sm" />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <UserAvatar src={commit.committer.avatar} name={commit.committer.name} size={24} />
            <span>
              <PersonLink name={commit.committer.name} className="font-medium text-foreground" /> committed{' '}
              <RelativeTime date={commit.committed_at} />
            </span>
          </div>
          <dl className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <div className="flex items-center gap-1.5">
              <dt>Parent</dt>
              <dd className="font-mono">
                {parent ? (
                  <Link
                    href={commitHref(repo, parent.id)}
                    title={splitMessage(parent.message).title}
                    className="text-blue-600 hover:underline dark:text-blue-400"
                  >
                    {shortId(parent.id)}
                  </Link>
                ) : (
                  'none'
                )}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="flex items-center gap-1.5">
                <GitCommitHorizontal className="h-4 w-4" aria-hidden />
                Commit
              </dt>
              <dd className="font-mono text-foreground" title={commit.id}>
                {shortId(commit.id)}
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <FileChanges changes={changes} repo={repo} commitId={commit.id} parentId={parent?.id ?? null} />
    </div>
  );
}
