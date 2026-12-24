'use client';

import { Archive, ArchiveRestore, MoreHorizontal, Settings, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { MyProject } from '@/server/projects';
import { repoPath } from '@/utils/projects';
import { projectActions } from '../list';

export type PendingAction = { kind: 'close' | 'reopen' | 'delete'; project: MyProject };

interface ProjectMenuProps {
  project: MyProject;
  onAction: (action: PendingAction) => void;
}

/** Nothing for members who can't manage the project, or if it has no address. */
export function ProjectMenu({ project, onAction }: ProjectMenuProps) {
  const can = projectActions(project);
  if (!project.owner.name || !(can.settings || can.close || can.delete)) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="-mr-2 -mt-1.5 shrink-0" id={`menu-${project.id}`}>
          <MoreHorizontal className="h-4 w-4" aria-hidden />
          <span className="sr-only">Actions for {project.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {can.settings && (
          <DropdownMenuItem asChild>
            <Link href={`${repoPath(project.owner.name, project.name)}/settings`} className="cursor-pointer">
              <Settings className="mr-2 h-4 w-4" aria-hidden />
              Settings
            </Link>
          </DropdownMenuItem>
        )}
        {can.close && (
          <DropdownMenuItem
            className="cursor-pointer"
            onSelect={() => onAction({ kind: project.closed ? 'reopen' : 'close', project })}
          >
            {project.closed ? (
              <ArchiveRestore className="mr-2 h-4 w-4" aria-hidden />
            ) : (
              <Archive className="mr-2 h-4 w-4" aria-hidden />
            )}
            {project.closed ? 'Reopen' : 'Close'}
          </DropdownMenuItem>
        )}
        {can.delete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="cursor-pointer text-red-600 focus:text-red-600 dark:text-red-400 dark:focus:text-red-400"
              onSelect={() => onAction({ kind: 'delete', project })}
            >
              <Trash2 className="mr-2 h-4 w-4" aria-hidden />
              Delete
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
