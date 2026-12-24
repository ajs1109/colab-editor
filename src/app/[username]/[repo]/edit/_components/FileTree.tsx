import { ChevronRight, File as FileIcon, Folder, FolderOpen, MoreHorizontal } from 'lucide-react';
import {
  type KeyboardEvent,
  type Ref,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { followInPage } from '@/components/repo/FileExplorer';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Person } from '@/lib/collab';
import { cn } from '@/lib/utils';
import { listNames } from '../_lib/names';
import { ASKS_ITSELF } from '../_lib/navigation';
import { type Tree, type TreeEntry, type TreeRow, findByTyping, folderOf, foldersAbove, rowsShifted, visibleRows } from '../_lib/tree';

export type TreeAction =
  | { kind: 'create'; type: 'file' | 'dir'; folder: string }
  | { kind: 'rename' | 'delete'; entry: TreeEntry };

export interface FileTreeHandle {
  focus(): void;
  /** Where a new file would go: the folder that the keyboard is at. */
  currentFolder(): string;
}

interface FileTreeProps {
  handle: Ref<FileTreeHandle>;
  tree: Tree;
  open: ReadonlySet<string>;
  onToggle: (folder: string, isOpen: boolean) => void;
  /** The file in the editor. */
  current: string;
  /** Files with uncommitted live edits, and by whom. */
  drafts: ReadonlyMap<string, Person[]>;
  myId?: string;
  hrefFor: (path: string) => string;
  onOpenFile: (path: string) => void;
  /** Leave out if nothing can be changed. */
  onAction?: (action: TreeAction) => void;
  /** Larger rows, for fingers. */
  roomy?: boolean;
}

/** Rows kept outside the visible part, so that scrolling doesn't show gaps. */
const SPARE_ROWS = 10;
const MAX_INDENT = 10;

/**
 * The ARIA tree pattern. Only the rows in view are in the page, so that thousands of files are no
 * problem. They all have the same height, which makes their places easy to work out.
 */
export function FileTree({ handle, tree, open, onToggle, current, drafts, myId, hrefFor, onOpenFile, onAction, roomy }: FileTreeProps) {
  const rowHeight = roomy ? 44 : 28;
  const rows = useMemo(() => visibleRows(tree, open), [tree, open]);
  const changedFolders = useMemo(() => new Set(Array.from(drafts.keys()).flatMap(foldersAbove)), [drafts]);

  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ first: 0, count: 0 });
  const [activePath, setActivePath] = useState(current);
  const [hovered, setHovered] = useState<string | null>(null);
  /** Stays while the menu fades out. */
  const [menuRow, setMenuRow] = useState<TreeRow | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const active = useRef<HTMLElement | null>(null);
  const hasFocus = useRef(false);
  const wantsFocus = useRef(false);
  const typed = useRef({ text: '', at: 0 });

  const found = rows.findIndex(({ path }) => path === activePath);
  const activeIndex = Math.max(0, found);

  const measure = useCallback(() => {
    const { scrollTop, clientHeight } = scroller.current!;
    const next = { first: Math.floor(scrollTop / rowHeight), count: Math.ceil(clientHeight / rowHeight) + 1 };
    setView((now) => (now.first === next.first && now.count === next.count ? now : next));
  }, [rowHeight]);

  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, [measure]);

  const scrollTo = (index: number, place: 'nearest' | 'center') => {
    const element = scroller.current!;
    const top = index * rowHeight;
    const { scrollTop, clientHeight } = element;
    if (top >= scrollTop && top + rowHeight <= scrollTop + clientHeight) return;
    if (place === 'center') element.scrollTop = top - (clientHeight - rowHeight) / 2;
    else element.scrollTop = top < scrollTop ? top : top + rowHeight - clientHeight;
    measure();
  };

  // Keep what the reader looks at in its place when rows come or go above it, then show the
  // open file if it is another one than before.
  const shownRows = useRef(rows);
  const revealed = useRef<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the height isn't known to React; nothing is set twice
  useLayoutEffect(() => {
    const element = scroller.current!;
    const before = shownRows.current;
    if (before !== rows) {
      shownRows.current = rows;
      const shift = element.scrollTop > 0 ? rowsShifted(before, rows, Math.floor(element.scrollTop / rowHeight)) : 0;
      if (shift) element.scrollTop += shift * rowHeight;
      if (!rows.some(({ path }) => path === activePath)) {
        // Its folder was closed, or it was deleted.
        const folder = foldersAbove(activePath).reverse().find((path) => rows.some((row) => row.path === path));
        const place = before.findIndex(({ path }) => path === activePath);
        setActivePath(folder ?? rows[Math.min(Math.max(place, 0), rows.length - 1)]?.path ?? '');
        // An element that is removed takes the focus with it, without a blur event.
        wantsFocus.current ||= hasFocus.current && document.activeElement === document.body;
      }
      measure();
    }
    // Hidden on a narrow screen: later, then.
    if (revealed.current === current || !element.clientHeight) return;
    const index = rows.findIndex(({ path }) => path === current);
    if (index < 0) return;
    revealed.current = current;
    setActivePath(current);
    scrollTo(index, 'center');
  });

  useLayoutEffect(() => {
    if (!wantsFocus.current) return;
    wantsFocus.current = false;
    active.current?.focus({ preventScroll: true });
  }, [activePath]);

  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) return;
    scrollTo(index, 'nearest');
    if (index === activeIndex && found >= 0) return active.current?.focus({ preventScroll: true });
    wantsFocus.current = true;
    setActivePath(row.path);
  };

  useImperativeHandle(handle, () => ({
    focus: () => focusRow(activeIndex),
    currentFolder: () => {
      const row = rows[activeIndex];
      if (!row) return '';
      return row.type === 'dir' ? row.path : folderOf(row.path);
    },
  }));

  const onKeyDown = (event: KeyboardEvent) => {
    const row = rows[activeIndex];
    if (!row || event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    const isDir = row.type === 'dir';
    if (key === 'ArrowDown') focusRow(Math.min(activeIndex + 1, rows.length - 1));
    else if (key === 'ArrowUp') focusRow(Math.max(activeIndex - 1, 0));
    else if (key === 'Home') focusRow(0);
    else if (key === 'End') focusRow(rows.length - 1);
    else if (key === 'PageDown') focusRow(Math.min(activeIndex + view.count - 2, rows.length - 1));
    else if (key === 'PageUp') focusRow(Math.max(activeIndex - view.count + 2, 0));
    else if (key === 'ArrowRight') {
      if (isDir && !row.isOpen) onToggle(row.path, true);
      else if (isDir && rows[activeIndex + 1]?.level > row.level) focusRow(activeIndex + 1);
    } else if (key === 'ArrowLeft') {
      if (row.isOpen) onToggle(row.path, false);
      else focusRow(rows.findIndex(({ path }) => path === folderOf(row.path)));
    } else if (key === 'Enter' || key === ' ') {
      if (isDir) onToggle(row.path, !row.isOpen);
      else if (key === ' ') active.current?.click();
      else return; // the link does it
    } else if (key === 'F2' && onAction) onAction({ kind: 'rename', entry: row });
    else if (key === 'Delete' && onAction) onAction({ kind: 'delete', entry: row });
    else if (key.length === 1 && !event.nativeEvent.isComposing) {
      const isGoingOn = event.timeStamp - typed.current.at < 700;
      typed.current = { text: (isGoingOn ? typed.current.text : '') + key, at: event.timeStamp };
      const index = findByTyping(rows, activeIndex, typed.current.text);
      if (index >= 0) focusRow(index);
    } else return;
    event.preventDefault();
  };

  const first = Math.max(0, view.first - SPARE_ROWS);
  const indexes = Array.from(rows.slice(first, view.first + view.count + SPARE_ROWS), (_, i) => first + i);
  // The row with the keyboard focus stays, wherever the tree is scrolled to.
  if (rows.length && !indexes.includes(activeIndex)) indexes.push(activeIndex);
  indexes.sort((a, b) => a - b);

  const choose = (action: TreeAction) => {
    // So that the dialog gives the focus back to the row, rather than to the menu that is gone.
    active.current?.focus({ preventScroll: true });
    onAction?.(action);
  };

  return (
    <div
      ref={scroller}
      onScroll={measure}
      onPointerLeave={() => setHovered(null)}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
    >
      <div className="relative" style={{ height: rows.length * rowHeight }}>
        <div
          role="tree"
          aria-label="Files"
          onKeyDown={onKeyDown}
          onFocus={() => (hasFocus.current = true)}
          onBlur={() => (hasFocus.current = false)}
        >
          {indexes.map((index) => {
            const row = rows[index];
            const isFile = row.type === 'file';
            const Row = isFile ? 'a' : 'div';
            const editors = drafts.get(row.path);
            const hasDraft = isFile ? !!editors : !row.isOpen && changedFolders.has(row.path);
            const label = editors?.length ? `Uncommitted edits by ${listNames(editors, myId)}` : 'Uncommitted edits';
            return (
              <Row
                key={row.path}
                ref={(element: HTMLElement | null) => {
                  if (element && index === activeIndex) active.current = element;
                }}
                role="treeitem"
                aria-level={row.level}
                aria-posinset={row.position}
                aria-setsize={row.siblings}
                aria-expanded={isFile ? undefined : row.isOpen}
                aria-current={row.path === current ? 'page' : undefined}
                tabIndex={index === activeIndex ? 0 : -1}
                title={hasDraft ? `${row.path}\n${label}` : row.path}
                onFocus={() => setActivePath(row.path)}
                onPointerEnter={() => setHovered(row.path)}
                {...(isFile
                  ? {
                      href: hrefFor(row.path),
                      draggable: false,
                      onClick: (event: React.MouseEvent) => followInPage(event, () => onOpenFile(row.path)),
                      ...ASKS_ITSELF,
                    }
                  : { onClick: () => onToggle(row.path, !row.isOpen) })}
                className={cn(
                  'absolute inset-x-0 flex cursor-pointer select-none items-center gap-1.5 pr-2 text-sm outline-none',
                  'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  onAction && 'pr-9',
                  hovered === row.path && 'bg-muted',
                  row.path === current && 'bg-primary/10 font-medium'
                )}
                style={{
                  top: index * rowHeight,
                  height: rowHeight,
                  paddingLeft: 8 + (Math.min(row.level, MAX_INDENT) - 1) * 12,
                }}
              >
                <ChevronRight
                  className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground', isFile && 'invisible', row.isOpen && 'rotate-90')}
                  aria-hidden
                />
                <Icon row={row} />
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                {hasDraft && (
                  <>
                    <span className="size-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
                    <span className="sr-only">, uncommitted edits</span>
                  </>
                )}
              </Row>
            );
          })}
        </div>

        {/* Beside the tree, because a tree may only contain tree items. */}
        {onAction && (
          <DropdownMenu modal={false} open={isMenuOpen} onOpenChange={setIsMenuOpen}>
            {indexes.map((index) => {
              const row = rows[index];
              const hasMenu = isMenuOpen && menuRow?.path === row.path;
              return (
                <button
                  key={row.path}
                  type="button"
                  aria-label={`Actions for ${row.name}`}
                  aria-haspopup="menu"
                  aria-expanded={hasMenu}
                  tabIndex={index === activeIndex ? 0 : -1}
                  onPointerEnter={() => setHovered(row.path)}
                  onClick={() => {
                    setActivePath(row.path);
                    setMenuRow(row);
                    setIsMenuOpen(true);
                  }}
                  className={cn(
                    'absolute right-1 flex items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground',
                    'opacity-0 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100',
                    (hovered === row.path || hasMenu) && 'opacity-100'
                  )}
                  style={{ top: index * rowHeight + 2, height: rowHeight - 4, width: roomy ? 36 : 24 }}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </button>
              );
            })}
            <DropdownMenuTrigger asChild>
              <span
                aria-hidden
                tabIndex={-1}
                className="pointer-events-none absolute right-1 w-6"
                style={{ top: Math.max(0, rows.findIndex(({ path }) => path === menuRow?.path)) * rowHeight, height: rowHeight }}
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                // Closed without choosing anything.
                if (document.activeElement === document.body) active.current?.focus({ preventScroll: true });
              }}
            >
              {menuRow?.type === 'dir' && (
                <>
                  <DropdownMenuItem onSelect={() => choose({ kind: 'create', type: 'file', folder: menuRow.path })}>
                    New file here
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => choose({ kind: 'create', type: 'dir', folder: menuRow.path })}>
                    New folder here
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem onSelect={() => menuRow && choose({ kind: 'rename', entry: menuRow })}>Rename</DropdownMenuItem>
              <DropdownMenuItem
                className="text-red-600 focus:text-red-600 dark:text-red-400 dark:focus:text-red-400"
                onSelect={() => menuRow && choose({ kind: 'delete', entry: menuRow })}
              >
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}

function Icon({ row }: { row: TreeRow }) {
  if (row.type === 'file') return <FileIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />;
  const Shape = row.isOpen ? FolderOpen : Folder;
  return <Shape className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden />;
}
