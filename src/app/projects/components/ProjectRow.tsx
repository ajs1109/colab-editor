import { Archive, Globe, Lock } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import type { ProjectSummary } from '@/server/projects';
import { repoPath } from '@/utils/projects';
import { formatDate } from '../list';

interface ProjectRowProps {
  project: ProjectSummary;
  /** Show "owner/name", for lists with projects of several people. */
  showOwner?: boolean;
  /** The visitor's own role. */
  role?: string;
  actions?: ReactNode;
}

const badge = 'gap-1 font-medium text-muted-foreground dark:text-muted-foreground';

export function ProjectRow({ project, showOwner, role, actions }: ProjectRowProps) {
  const { owner, name } = project;
  return (
    <li className="flex items-start gap-3 px-4 py-4 sm:px-5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <h3 className="min-w-0 break-words text-base font-semibold">
            {showOwner && owner.name && (
              <span className="font-normal">
                <Link
                  href={`/u/${encodeURIComponent(owner.name)}`}
                  className="text-muted-foreground hover:underline"
                >
                  {owner.name}
                </Link>
                <span className="mx-1 text-muted-foreground">/</span>
              </span>
            )}
            {owner.name ? (
              <Link
                href={repoPath(owner.name, name)}
                className="text-blue-700 hover:underline dark:text-blue-400"
              >
                {name}
              </Link>
            ) : (
              name
            )}
          </h3>
          <Badge variant="outline" className={badge}>
            {project.is_public ? <Globe className="h-3 w-3" aria-hidden /> : <Lock className="h-3 w-3" aria-hidden />}
            {project.is_public ? 'Public' : 'Private'}
          </Badge>
          {project.closed && (
            <Badge
              variant="outline"
              className="gap-1 border-amber-300 font-medium text-amber-800 dark:border-amber-800 dark:text-amber-400"
            >
              <Archive className="h-3 w-3" aria-hidden />
              Closed
            </Badge>
          )}
          {role && (
            <Badge variant="secondary" className="font-medium">
              <span className="sr-only">Your role: </span>
              <span className="capitalize">{role}</span>
            </Badge>
          )}
        </div>
        {project.description && (
          <p className="mt-1.5 line-clamp-2 break-words text-sm text-muted-foreground">{project.description}</p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">Updated {formatDate(project.active_at)}</p>
      </div>
      {actions}
    </li>
  );
}
