'use client';

// Shows what activity.ts knows: in the list of files, above it, and when there are new commits.
import { GitCommitHorizontal, PencilLine, X } from 'lucide-react';
import { UserAvatar } from '@/components/Avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { type Activity, draftText, editingText, type Person } from './activity';
import { parentOf } from './paths';

const MAX_AVATARS = 3;

function Avatars({ people, size }: { people: Person[]; size: number }) {
  return (
    <span className="flex shrink-0 items-center -space-x-1.5" aria-hidden>
      {people.slice(0, MAX_AVATARS).map((person) => (
        <UserAvatar
          key={person.id}
          src={person.avatar}
          name={person.name}
          size={size}
          className="border-emerald-600 ring-1 ring-emerald-600 dark:border-emerald-400 dark:ring-emerald-400"
        />
      ))}
      {people.length > MAX_AVATARS && (
        <span className="pl-2.5 text-xs text-muted-foreground">+{people.length - MAX_AVATARS}</span>
      )}
    </span>
  );
}

/** Beside a file or folder in the list. */
export function EntryActivity({ activity, isFolder, compact }: { activity: Activity; isFolder: boolean; compact: boolean }) {
  const { editing, hasDraft } = activity;
  const draft = isFolder ? 'Contains uncommitted changes' : draftText(activity);
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-2 pr-3 text-xs">
      {hasDraft && (
        <span className="flex min-w-0 items-center gap-1.5 text-amber-700 dark:text-amber-400" title={draft}>
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
          <span className={cn('sr-only', !compact && !isFolder && 'md:not-sr-only md:max-w-72 md:truncate')}>{draft}</span>
        </span>
      )}
      {editing.length > 0 && (
        <span title={editingText(editing)}>
          <Avatars people={editing} size={20} />
          <span className="sr-only">{editingText(editing)}</span>
        </span>
      )}
    </span>
  );
}

/** Beside the path of an open file. */
export function FileActivity({ activity }: { activity: Activity }) {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {activity.editing.length > 0 && (
        <span className="flex items-center gap-1.5">
          <Avatars people={activity.editing} size={20} />
          {editingText(activity.editing)}
        </span>
      )}
      {activity.hasDraft && (
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
          {draftText(activity)}
        </span>
      )}
    </p>
  );
}

/** Everyone who is editing something in the repository, and the way there. */
export function EditingNow({
  editing,
  onOpen,
}: {
  editing: { person: Person; path: string }[];
  onOpen: (path: string) => void;
}) {
  if (!editing.length) return null;
  const people = Array.from(new Map(editing.map(({ person }) => [person.id, person])).values());
  const label = `${people.length} ${people.length === 1 ? 'person' : 'people'} editing now`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-9 shrink-0 gap-2 px-2" title={editingText(people)}>
          <Avatars people={people} size={22} />
          <span className="sr-only sm:not-sr-only">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={16} className="max-h-80 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto">
        <DropdownMenuLabel>Editing now</DropdownMenuLabel>
        {editing.map(({ person, path }) => (
          <DropdownMenuItem key={`${person.id} ${path}`} className="gap-2.5" onSelect={() => onOpen(path)}>
            <UserAvatar src={person.avatar} name={person.name} size={24} />
            <span className="min-w-0">
              <span className="block truncate font-medium">{person.name}</span>
              <span className="block truncate text-xs text-muted-foreground" title={path}>
                <PencilLine className="mr-1 inline h-3 w-3" aria-hidden />
                {path.slice(path.lastIndexOf('/') + 1)}
                {parentOf(path) && ` in ${parentOf(path)}`}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Floats, so that nothing moves under the reader. */
export function NewCommits({ by, onRefresh, onDismiss }: { by: string | null; onRefresh: () => void; onDismiss: () => void }) {
  return (
    <div className="fixed inset-x-4 bottom-4 z-40 mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full border bg-popover py-1.5 pl-4 pr-1.5 text-sm text-popover-foreground shadow-lg">
      <GitCommitHorizontal className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate">New commits{by && ` by ${by}`}</span>
      <Button size="sm" className="h-8 shrink-0 rounded-full" onClick={onRefresh}>
        Refresh
      </Button>
      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-full" onClick={onDismiss}>
        <X className="h-4 w-4" aria-hidden />
        <span className="sr-only">Dismiss</span>
      </Button>
    </div>
  );
}
