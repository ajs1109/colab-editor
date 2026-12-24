'use client';

import { Check, ChevronDown, ChevronLeft, ChevronRight, FolderTree, GitCommitHorizontal, Users } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { UserAvatar } from '@/components/Avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { CommitSummary } from '@/server/commits';
import type { UserCard } from '@/server/projects';
import { groupByDay, pageNumbers, splitMessage } from './history';
import { commitHref, commitsHref, pathHref, type RepoRef, shortId } from './paths';
import { PersonLink, profileHref } from './Person';
import { RelativeTime, useHydrated } from './RelativeTime';

interface CommitHistoryProps {
  repo: RepoRef;
  commits: CommitSummary[];
  /** Commits on all pages. */
  total: number;
  page: number;
  pageCount: number;
  /** Username the list is filtered by. */
  committer?: string;
  people: UserCard[];
}

export default function CommitHistory({ repo, commits, total, page, pageCount, committer, people }: CommitHistoryProps) {
  const hydrated = useHydrated();
  const timeZone = hydrated ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          Commits <span className="ml-1 text-sm font-normal text-muted-foreground">{total.toLocaleString('en-US')}</span>
        </h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="max-w-full">
              <Users className="mr-2 h-4 w-4 shrink-0" aria-hidden />
              <span className="sr-only">Committer: </span>
              <span className="truncate">{committer ?? 'Everyone'}</span>
              <ChevronDown className="ml-2 h-4 w-4 shrink-0" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
            <FilterItem href={commitsHref(repo)} selected={!committer}>
              Everyone
            </FilterItem>
            {people
              .filter((person) => profileHref(person.name))
              .map((person) => (
                <FilterItem
                  key={person.id}
                  href={commitsHref(repo, { committer: person.name })}
                  selected={person.name === committer}
                >
                  <UserAvatar src={person.avatar} name={person.name} size={20} className="mr-2" />
                  <span className="truncate">{person.name}</span>
                </FilterItem>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {groupByDay(commits, timeZone).map((group) => (
        <section key={group.commits[0].id} aria-label={group.day}>
          <h3 className="mb-2 flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <GitCommitHorizontal className="h-4 w-4" aria-hidden />
            {group.day}
          </h3>
          <ul className="list-none divide-y rounded-lg border bg-card">
            {group.commits.map((commit) => (
              <CommitRow key={commit.id} repo={repo} commit={commit} />
            ))}
          </ul>
        </section>
      ))}

      {!commits.length && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-14 text-center text-sm text-muted-foreground">
          <GitCommitHorizontal className="h-8 w-8" aria-hidden />
          <p className="[overflow-wrap:anywhere]">
            {total ? 'There are no commits on this page.' : committer ? `No commits by ${committer} in this repository.` : 'No commits yet.'}
          </p>
          {(total > 0 || committer) && (
            <Button variant="outline" size="sm" asChild>
              <Link href={commitsHref(repo, total ? { committer } : {})}>{total ? 'First page' : 'Show all commits'}</Link>
            </Button>
          )}
        </div>
      )}

      {pageCount > 1 && page <= pageCount && (
        <nav aria-label="Pages" className="flex flex-wrap items-center justify-center gap-1">
          <PageLink href={page > 1 ? commitsHref(repo, { committer, page: page - 1 }) : null} rel="prev">
            <ChevronLeft className="h-4 w-4 sm:mr-1" aria-hidden />
            <span className="sr-only sm:not-sr-only">Newer</span>
          </PageLink>
          {pageNumbers(page, pageCount).map((number, i) =>
            number === null ? (
              <span key={`gap-${i}`} className="px-1 text-muted-foreground" aria-hidden>
                …
              </span>
            ) : (
              <PageLink key={number} href={commitsHref(repo, { committer, page: number })} isCurrent={number === page}>
                <span className="sr-only">Page </span>
                {number}
              </PageLink>
            )
          )}
          <PageLink href={page < pageCount ? commitsHref(repo, { committer, page: page + 1 }) : null} rel="next">
            <span className="sr-only sm:not-sr-only">Older</span>
            <ChevronRight className="h-4 w-4 sm:ml-1" aria-hidden />
          </PageLink>
        </nav>
      )}
    </div>
  );
}

function FilterItem({ href, selected, children }: { href: string; selected: boolean; children: ReactNode }) {
  return (
    <DropdownMenuItem asChild>
      <Link href={href} aria-current={selected || undefined} className="flex w-full cursor-pointer items-center">
        {children}
        {selected && <Check className="ml-auto h-4 w-4 shrink-0" aria-hidden />}
      </Link>
    </DropdownMenuItem>
  );
}

function PageLink({
  href,
  isCurrent = false,
  rel,
  children,
}: {
  href: string | null;
  isCurrent?: boolean;
  rel?: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant={isCurrent ? 'secondary' : 'ghost'}
      size="sm"
      className={cn('min-w-9 px-2.5', !href && 'pointer-events-none opacity-50')}
      asChild
    >
      {href ? (
        <Link href={href} rel={rel} aria-current={isCurrent ? 'page' : undefined}>
          {children}
        </Link>
      ) : (
        <span aria-disabled>{children}</span>
      )}
    </Button>
  );
}

function CommitRow({ repo, commit }: { repo: RepoRef; commit: CommitSummary }) {
  const { title, body } = splitMessage(commit.message);
  return (
    <li className="flex items-center gap-3 px-3 py-3 sm:px-4">
      <UserAvatar src={commit.committer.avatar} name={commit.committer.name} size={32} className="hidden sm:flex" />
      <div className="min-w-0 flex-1">
        <Link
          href={commitHref(repo, commit.id)}
          className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] hover:underline"
        >
          {title}
          {body && <span className="text-muted-foreground"> …</span>}
        </Link>
        <p className="mt-1 flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
          <UserAvatar src={commit.committer.avatar} name={commit.committer.name} size={16} className="mr-1 sm:hidden" />
          <PersonLink name={commit.committer.name} className="font-medium text-foreground" />
          <span>
            committed <RelativeTime date={commit.committed_at} />
          </span>
        </p>
      </div>
      <Link
        href={commitHref(repo, commit.id)}
        className="hidden font-mono text-xs text-muted-foreground hover:text-foreground hover:underline sm:block"
      >
        {shortId(commit.id)}
      </Link>
      <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" asChild>
        <Link href={pathHref(repo, '', commit.id)} title="Browse files at this commit">
          <FolderTree className="h-4 w-4" aria-hidden />
          <span className="sr-only">Browse files at {shortId(commit.id)}</span>
        </Link>
      </Button>
    </li>
  );
}
