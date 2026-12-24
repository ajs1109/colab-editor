'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { File as FileIcon, Search } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog, DialogOverlay, DialogPortal } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { type FuzzyMatch, fuzzyIndex, fuzzySearch, MAX_QUERY_LENGTH } from './fuzzy';

const MAX_RESULTS = 50;
const PAGE = 8;

interface FileFinderProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The files to choose from, in the order to list them before anything is typed. */
  paths: string[];
  onSelect: (path: string) => void;
  /**
   * Called when the dialog is gone after a choice, to put the keyboard focus where the file
   * is now shown. After closing without one, focus returns to where it was.
   */
  onSelected?: () => void;
}

/** Ctrl+P or Cmd+P calls `open` instead of printing the page, unless a dialog is open. */
export function useFileFinderShortcut(open: () => void, isEnabled = true) {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    if (!isEnabled) return;
    const handle = (event: globalThis.KeyboardEvent) => {
      if (!isShortcut(event) || document.querySelector('[role=dialog][data-state=open]')) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current();
    };
    // Before the page's own handlers, such as those of the code editor.
    window.addEventListener('keydown', handle, true);
    return () => window.removeEventListener('keydown', handle, true);
  }, [isEnabled]);
}

const isShortcut = (event: Pick<globalThis.KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>) =>
  event.key.toLowerCase() === 'p' && event.ctrlKey !== event.metaKey && !event.shiftKey && !event.altKey;

/** The shortcut as this device writes it; null until that is known. */
export function useFileFinderKeys(): string | null {
  const [keys, setKeys] = useState<string | null>(null);
  useEffect(() => setKeys(/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘P' : 'Ctrl P'), []);
  return keys;
}

/** A dialog to go to a file by typing parts of its path. */
export function FileFinder({ open, onOpenChange, onSelected, ...props }: FileFinderProps) {
  const hasSelected = useRef(false);
  const focusedBefore = useRef<Element | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/50 dark:bg-black/70" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            hasSelected.current = false;
            focusedBefore.current = document.activeElement;
          }}
          onCloseAutoFocus={(event) => {
            // Radix only knows how to return to a DialogTrigger, and there is none.
            event.preventDefault();
            if (hasSelected.current) onSelected?.();
            else (focusedBefore.current as HTMLElement | null)?.focus?.();
          }}
          // Near the top, so that it stays put while the list changes and clear of an on-screen keyboard.
          className="fixed inset-x-4 top-[10vh] z-50 mx-auto flex max-h-[min(32rem,75dvh)] max-w-xl flex-col overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg outline-none"
        >
          <DialogPrimitive.Title className="sr-only">Go to file</DialogPrimitive.Title>
          <Finder
            {...props}
            onSelect={(path) => {
              hasSelected.current = true;
              onOpenChange(false);
              props.onSelect(path);
            }}
          />
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}

function Finder({ paths, onSelect }: Pick<FileFinderProps, 'paths' | 'onSelect'>) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const index = useMemo(() => fuzzyIndex(paths), [paths]);
  // Typing stays smooth even if a search takes longer than a frame.
  const deferredQuery = useDeferredValue(query);
  const { matches, total } = useMemo(() => fuzzySearch(index, deferredQuery, MAX_RESULTS), [index, deferredQuery]);
  const current = Math.min(active, matches.length - 1);

  useEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' });
  }, [current, matches]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const last = matches.length - 1;
    let next: number;
    if (event.key === 'ArrowDown' || isShortcut(event)) next = current >= last ? 0 : current + 1;
    else if (event.key === 'ArrowUp') next = current <= 0 ? last : current - 1;
    else if (event.key === 'PageDown') next = Math.min(current + PAGE, last);
    else if (event.key === 'PageUp') next = Math.max(current - PAGE, 0);
    else if (event.key === 'Enter') {
      event.preventDefault();
      // What is listed may still be for the text before the last key press.
      const chosen = query === deferredQuery ? matches[current] : fuzzySearch(index, query, 1).matches[0];
      if (chosen) onSelect(chosen.path);
      return;
    } else return;
    event.preventDefault();
    setActive(Math.max(next, 0));
  };

  const summary = !total ? 'No matching files' : `${total.toLocaleString('en-US')} ${total === 1 ? 'file' : 'files'}`;
  return (
    <>
      <div className="flex items-center gap-2.5 border-b px-3">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          type="text"
          role="combobox"
          aria-label="File name or path"
          aria-autocomplete="list"
          aria-expanded={matches.length > 0}
          aria-controls={`${id}-list`}
          aria-activedescendant={matches.length ? `${id}-${current}` : undefined}
          placeholder="Go to file"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={MAX_QUERY_LENGTH}
          // 16px: iOS zooms in on anything smaller.
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={handleKeyDown}
        />
        <DialogPrimitive.Close className="rounded border px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <span aria-hidden>Esc</span>
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </div>

      <ul ref={list} id={`${id}-list`} role="listbox" aria-label="Files" className="min-h-0 list-none overflow-y-auto p-1 empty:hidden">
        {matches.map((match, i) => (
          <li
            key={match.path}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === current}
            aria-label={match.path}
            title={match.path}
            // Keeps the focus, and an on-screen keyboard, where they are.
            onMouseDown={(event) => event.preventDefault()}
            // Browsers also report a move when the list scrolls under a resting pointer.
            onMouseMove={(event) => (event.movementX || event.movementY) && i !== current && setActive(i)}
            onClick={() => onSelect(match.path)}
            className={cn(
              'flex min-h-11 cursor-pointer scroll-my-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-sm sm:min-h-9',
              i === current && 'bg-accent text-accent-foreground'
            )}
          >
            <FileIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <MatchedPath {...match} />
          </li>
        ))}
      </ul>

      {!total && (
        <p className="p-6 text-center text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {paths.length ? <>No file matches “{deferredQuery.trim()}”</> : 'There are no files yet'}
        </p>
      )}
      <p role="status" className={cn('border-t px-3 py-2 text-xs text-muted-foreground', !total && 'sr-only')}>
        {summary}
        {total > matches.length && `, showing the first ${matches.length}`}
      </p>
    </>
  );
}

/** The file name, then its folder, with the matching characters in bold. */
function MatchedPath({ path, positions }: FuzzyMatch) {
  const nameStart = path.lastIndexOf('/') + 1;
  const matched = new Set(positions);
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-x-2 sm:flex-row sm:items-baseline">
      <span className="truncate sm:max-w-[70%] sm:shrink-0">{highlight(path, nameStart, path.length, matched)}</span>
      {nameStart > 0 && (
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {highlight(path, 0, nameStart - 1, matched)}
        </span>
      )}
    </span>
  );
}

function highlight(path: string, from: number, to: number, matched: Set<number>): ReactNode[] {
  const parts: ReactNode[] = [];
  for (let start = from; start < to; ) {
    let end = start + 1;
    while (end < to && matched.has(end) === matched.has(start)) end++;
    const text = path.slice(start, end);
    parts.push(
      matched.has(start) ? (
        <mark key={start} className="bg-transparent font-semibold text-blue-700 dark:text-blue-300">
          {text}
        </mark>
      ) : (
        text
      )
    );
    start = end;
  }
  return parts;
}
