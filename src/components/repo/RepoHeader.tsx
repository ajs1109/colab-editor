import { Archive, Code, GitCommitHorizontal, Globe, Lock, Settings } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { UserAvatar } from '@/components/Avatar';
import { cn } from '@/lib/utils';
import type { RepositoryDetails } from '@/server/projects';
import type { RepoPermissions } from '@/utils/supabase/repo-files';
import { commitsHref, repoHref } from './paths';
import { PersonLink, profileHref } from './Person';

export type RepoTab = 'code' | 'commits' | 'settings';

const MAX_AVATARS = 5;

export function RepoHeader({
  repository,
  permissions,
  currentTab,
}: {
  repository: RepositoryDetails;
  permissions: RepoPermissions;
  currentTab: RepoTab;
}) {
  const { creator } = repository;
  const repo = { owner: creator.name, name: repository.name };
  // The owner has a membership row too, but may lack one in old repositories.
  const members = [creator, ...repository.members.filter((member) => member.id !== creator.id)];
  const hidden = members.length - MAX_AVATARS;
  const created = new Date(repository.created_at);

  const tabs = [
    { id: 'code', name: 'Code', href: repoHref(repo), icon: Code },
    { id: 'commits', name: 'Commits', href: commitsHref(repo), icon: GitCommitHorizontal },
    ...(permissions.admin
      ? [{ id: 'settings', name: 'Settings', href: `${repoHref(repo)}/settings`, icon: Settings }]
      : []),
  ];

  return (
    <header className="border-b bg-muted/30">
      <div className="container px-4 pt-5 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
          <div className="min-w-0 max-w-full">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1 className="min-w-0 text-xl [overflow-wrap:anywhere] sm:text-2xl">
                <PersonLink name={creator.name} className="text-muted-foreground hover:text-foreground" />
                <span className="mx-1.5 text-muted-foreground" aria-hidden>
                  /
                </span>
                <Link href={repoHref(repo)} className="font-semibold hover:underline">
                  {repository.name}
                </Link>
              </h1>
              <Status icon={repository.is_public ? Globe : Lock}>{repository.is_public ? 'Public' : 'Private'}</Status>
              {repository.closed && (
                <Status icon={Archive} className="border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300">
                  Closed
                </Status>
              )}
            </div>
            {repository.description && (
              <p className="mt-2 max-w-3xl text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {repository.description}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
            <ul className="flex list-none -space-x-2" aria-label="Members">
              {members.slice(0, MAX_AVATARS).map((member) => {
                const href = profileHref(member.name);
                const avatar = <UserAvatar src={member.avatar} name={member.name} size={32} className="border-2 border-background" />;
                return (
                  <li key={member.id} title={member.name}>
                    {href ? (
                      <Link
                        href={href}
                        aria-label={member.name}
                        className="relative block rounded-full outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {avatar}
                      </Link>
                    ) : (
                      avatar
                    )}
                  </li>
                );
              })}
              {hidden > 0 && (
                <li className="relative flex h-8 min-w-8 items-center justify-center rounded-full border-2 border-background bg-muted px-1 text-xs font-medium">
                  +{hidden}
                  <span className="sr-only"> more members</span>
                </li>
              )}
            </ul>
            <p>
              Created by <PersonLink name={creator.name} className="font-medium text-foreground" /> on{' '}
              <time dateTime={repository.created_at} className="whitespace-nowrap">
                {created.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })}
              </time>
            </p>
          </div>
        </div>

        <nav aria-label="Repository" className="-mx-1 mt-4 flex overflow-x-auto">
          {tabs.map(({ id, name, href, icon: Icon }) => (
            <Link
              key={id}
              href={href}
              aria-current={currentTab === id ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4',
                currentTab === id
                  ? 'border-foreground text-foreground'
                  : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground'
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {name}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}

function Status({ icon: Icon, className, children }: { icon: typeof Lock; className?: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium text-muted-foreground',
        className
      )}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {children}
    </span>
  );
}
