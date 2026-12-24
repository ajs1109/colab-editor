'use client';

import { File as FileIcon, Folder, FolderOpen, MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import { type MouseEvent, type ReactNode, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { File as RepoFile } from '@/types/project';
import type { Activity } from './activity';
import type { FileAction } from './FileActionDialog';
import { useFileFinderKeys } from './FileFinder';
import { EntryActivity } from './LiveActivity';
import { childrenOf, formatSize, parentOf } from './paths';

interface FileExplorerProps {
  files: RepoFile[];
  /** The folder to list; '' is the top. */
  folder: string;
  /** The open file, if one is. */
  selectedPath?: string;
  hrefFor: (path: string) => string;
  onOpen: (path: string) => void;
  /** Opens the dialog to go to any file of the repository. */
  onFind: () => void;
  /** Who is doing what, by path. */
  activity?: Map<string, Activity>;
  /** More controls for the bar at the top. */
  tools?: ReactNode;
  /** Leave out for a read-only explorer. */
  onAction?: (action: FileAction) => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  /** Narrow column next to an open file. */
  compact?: boolean;
  className?: string;
}

export function FileExplorer({
  files,
  folder,
  selectedPath,
  hrefFor,
  onOpen,
  onFind,
  activity,
  tools,
  onAction,
  onRefresh,
  isRefreshing = false,
  compact = false,
  className,
}: FileExplorerProps) {
  const shown = useMemo(() => childrenOf(files, folder), [files, folder]);
  const keys = useFileFinderKeys();

  return (
    <section aria-label="Files" className={cn('min-w-0 rounded-lg border bg-card', className)}>
      <div className={cn('flex items-center justify-end gap-2 border-b p-2', !compact && 'flex-wrap sm:flex-nowrap')}>
        <button
          type="button"
          onClick={onFind}
          className={cn(
            'flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-background px-2.5 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
            // A line of its own on phones
            !compact && 'basis-full sm:max-w-sm sm:basis-0'
          )}
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate">Go to file</span>
          {keys && (
            <kbd className="ml-auto hidden shrink-0 rounded border px-1.5 font-sans text-xs sm:block" aria-hidden>
              {keys}
            </kbd>
          )}
        </button>
        {!compact && <span className="hidden flex-1 sm:block" />}
        {tools}
        {onRefresh && (
          <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={onRefresh} disabled={isRefreshing}>
            <RefreshCw className={cn('h-4 w-4', isRefreshing && 'animate-spin')} aria-hidden />
            <span className="sr-only">{isRefreshing ? 'Refreshing' : 'Refresh files'}</span>
          </Button>
        )}
        {onAction && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className={cn('shrink-0', compact && 'w-9 px-0')}>
                <Plus className={cn('h-4 w-4', !compact && 'mr-1')} aria-hidden />
                <span className={compact ? 'sr-only' : undefined}>New</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onAction({ kind: 'create', type: 'file', folder })}>
                <FileIcon className="mr-2 h-4 w-4" aria-hidden />
                New file
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onAction({ kind: 'create', type: 'dir', folder })}>
                <Folder className="mr-2 h-4 w-4" aria-hidden />
                New folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {(shown.length > 0 || folder) && (
        <ul className="list-none divide-y">
          {folder && (
            <li className="relative flex items-center hover:bg-muted/50">
              <EntryLink href={hrefFor(parentOf(folder))} onOpen={() => onOpen(parentOf(folder))}>
                <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <span aria-hidden>..</span>
                <span className="sr-only">Parent folder</span>
              </EntryLink>
            </li>
          )}
          {shown.map((file) => (
            <li
              key={file.path}
              className={cn(
                'relative flex items-center hover:bg-muted/50',
                file.path === selectedPath && 'bg-muted hover:bg-muted'
              )}
            >
              <EntryLink
                href={hrefFor(file.path)}
                onOpen={() => onOpen(file.path)}
                isCurrent={file.path === selectedPath}
              >
                {file.type === 'dir' ? (
                  <Folder className="h-4 w-4 shrink-0 fill-current text-sky-600 dark:text-sky-400" aria-hidden />
                ) : (
                  <FileIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="min-w-0 flex-1 truncate" title={file.path}>
                  {file.name}
                  {file.type === 'dir' && <span className="sr-only"> (folder)</span>}
                </span>
                {!compact && file.type === 'file' && file.size != null && (
                  <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">
                    {formatSize(file.size)}
                  </span>
                )}
              </EntryLink>
              {activity?.has(file.path) && (
                <EntryActivity activity={activity.get(file.path)!} isFolder={file.type === 'dir'} compact={compact} />
              )}
              {onAction && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="mr-1 h-9 w-9 shrink-0 text-muted-foreground">
                      <MoreHorizontal className="h-4 w-4" aria-hidden />
                      <span className="sr-only">Actions for {file.name}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onAction({ kind: 'rename', file })}>Rename</DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-red-600 focus:text-red-600 dark:text-red-400 dark:focus:text-red-400"
                      onSelect={() => onAction({ kind: 'delete', file })}
                    >
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </li>
          ))}
        </ul>
      )}

      {!shown.length && (
        <p className={cn('p-6 text-center text-sm text-muted-foreground', folder && 'border-t')}>
          This folder is empty
        </p>
      )}
    </section>
  );
}

/** A real link, so that it can be opened in a new tab, but followed without a page load. */
function EntryLink({
  href,
  onOpen,
  isCurrent = false,
  children,
}: {
  href: string;
  onOpen: () => void;
  isCurrent?: boolean;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      onClick={(event) => followInPage(event, onOpen)}
      aria-current={isCurrent || undefined}
      className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-10"
    >
      {children}
    </a>
  );
}

export function followInPage(event: MouseEvent, follow: () => void) {
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  follow();
}
