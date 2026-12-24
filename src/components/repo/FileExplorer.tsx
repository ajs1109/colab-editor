'use client';

import { File as FileIcon, Folder, FolderOpen, MoreHorizontal, Plus, RefreshCw, Search } from 'lucide-react';
import { type MouseEvent, type ReactNode, useDeferredValue, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { File as RepoFile } from '@/types/project';
import type { FileAction } from './FileActionDialog';
import { childrenOf, formatSize, parentOf, searchFiles } from './paths';

const MAX_RESULTS = 100;

interface FileExplorerProps {
  files: RepoFile[];
  /** The folder to list; '' is the top. */
  folder: string;
  /** The open file, if one is. */
  selectedPath?: string;
  hrefFor: (path: string) => string;
  onOpen: (path: string) => void;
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
  onAction,
  onRefresh,
  isRefreshing = false,
  compact = false,
  className,
}: FileExplorerProps) {
  const [filter, setFilter] = useState('');
  const query = useDeferredValue(filter.trim());
  const found = useMemo(() => (query ? searchFiles(files, query) : null), [files, query]);
  const shown = useMemo(
    () => found?.slice(0, MAX_RESULTS) ?? childrenOf(files, folder),
    [found, files, folder]
  );

  const open = (path: string) => {
    setFilter('');
    onOpen(path);
  };

  return (
    <section aria-label="Files" className={cn('min-w-0 rounded-lg border bg-card', className)}>
      <div className="flex items-center gap-2 border-b p-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            aria-label="Find a file by name"
            placeholder="Find a file"
            className="h-9 bg-background pl-8 text-base dark:bg-background sm:text-sm"
            autoComplete="off"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setFilter('');
              if (event.key === 'Enter' && filter.trim()) {
                const first = searchFiles(files, filter)[0];
                if (first) open(first.path);
              }
            }}
          />
        </div>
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

      <p className="sr-only" role="status">
        {found && `${found.length} ${found.length === 1 ? 'match' : 'matches'}`}
      </p>

      {shown.length || (folder && !found) ? (
        <ul className="list-none divide-y">
          {folder && !found && (
            <li className="relative flex items-center hover:bg-muted/50">
              <EntryLink href={hrefFor(parentOf(folder))} onOpen={() => open(parentOf(folder))}>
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
                onOpen={() => open(file.path)}
                isCurrent={file.path === selectedPath}
              >
                {file.type === 'dir' ? (
                  <Folder className="h-4 w-4 shrink-0 fill-current text-sky-600 dark:text-sky-400" aria-hidden />
                ) : (
                  <FileIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className={cn('min-w-0 flex-1', found ? '[overflow-wrap:anywhere]' : 'truncate')} title={file.path}>
                  {found && parentOf(file.path) && (
                    <span className="text-muted-foreground">{parentOf(file.path)}/</span>
                  )}
                  {file.name}
                  {file.type === 'dir' && <span className="sr-only"> (folder)</span>}
                </span>
                {!compact && file.type === 'file' && file.size != null && (
                  <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:inline">
                    {formatSize(file.size)}
                  </span>
                )}
              </EntryLink>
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
      ) : null}

      {!shown.length && (
        <p className={cn('p-6 text-center text-sm text-muted-foreground', folder && !found && 'border-t')}>
          {found ? `No file matches “${query}”` : 'This folder is empty'}
        </p>
      )}
      {found && found.length > MAX_RESULTS && (
        <p className="border-t p-3 text-center text-xs text-muted-foreground">
          The first {MAX_RESULTS} of {found.length} matches. Type more to narrow them down.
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
