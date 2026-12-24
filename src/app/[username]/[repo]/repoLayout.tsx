'use client';

import { usePathname } from 'next/navigation';
import { RepoHeader, type RepoTab } from '@/components/repo/RepoHeader';
import type { RepositoryDetails } from '@/server/projects';
import type { RepoPermissions } from '@/utils/supabase/repo-files';

function tabFor(pathname: string): RepoTab {
  const page = pathname.split('/')[3];
  if (page === 'commits' || page === 'commit') return 'commits';
  return page === 'settings' ? 'settings' : 'code';
}

/** The frame around every page of a repository. `repoData` is what getProject returns. */
export default function RepositoryLayout({
  children,
  repoData: { repository, permissions },
}: {
  children: React.ReactNode;
  repoData: { repository: RepositoryDetails; permissions: RepoPermissions };
}) {
  return (
    <div className="min-h-[calc(100vh-4rem)] bg-background text-foreground">
      <RepoHeader repository={repository} permissions={permissions} currentTab={tabFor(usePathname() ?? '')} />
      {children}
    </div>
  );
}
