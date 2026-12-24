'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { FolderTree, Minus, PanelLeft, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Person, activityByPath, whoEdits } from '@/components/repo/activity';
import { FileActionDialog } from '@/components/repo/FileActionDialog';
import { FileFinder, useFileFinderShortcut } from '@/components/repo/FileFinder';
import { editHref, repoHref } from '@/components/repo/paths';
import { Button } from '@/components/ui/button';
import { Dialog, DialogOverlay, DialogPortal, DialogTrigger } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';
import { useCodeEditorStore } from '@/stores/useCodeEditorStore';
import { useFileList, useMonaco, useRepoConnection } from '../_lib/hooks';
import { editTitle, pathFromEditUrl } from '../_lib/names';
import { useFileAt, useLeaveGuard } from '../_lib/navigation';
import type { EditRepo, LoadedFile, LostEdits } from '../_lib/repo-connection';
import { buildTree, folderOf, foldersAbove, isWithin, moved, nameOf } from '../_lib/tree';
import { ChangeDialog, type EntryChange } from './ChangeDialog';
import type { FileMemory } from './CodeEditor';
import { FileEditor, NO_STATE } from './FileEditor';
import { FilesPanel } from './FilesPanel';
import type { FileTreeHandle, TreeAction } from './FileTree';
import { LostEditsDialog, announceLostEdits } from './LostEditsDialog';

const SIDEBAR_KEY = 'editor-files';

interface EditPageProps {
  repo: EditRepo;
  file: LoadedFile;
  /** Everyone who can edit the files. */
  writers: Person[];
}

/**
 * The editor for one repository: its files, and one of them open. The address says which one, so
 * that Back, Forward and reloading work. `file` is the one that the page was loaded with; others
 * are loaded here. Everything about a single file is in FileEditor, which is mounted per path:
 * leaving a file stores its last edits, and opening it again waits for that.
 */
export default function EditPage({ repo, file, writers }: EditPageProps) {
  const connection = useRepoConnection(repo, file.commitId);
  const monaco = useMonaco();
  const list = useFileList(connection);
  const { toast } = useToast();
  const { fontSize, setFontSize } = useCodeEditorStore();

  const pathname = usePathname() ?? '';
  const path = pathFromEditUrl(pathname);
  const { state, retry, setDeleted } = useFileAt(connection, path, file);
  const [editorState, setEditorState] = useState(NO_STATE);
  const mayLeave = useLeaveGuard(editorState.question, pathname);
  const memories = useRef(new Map<string, FileMemory>());
  const [peopleSlot, setPeopleSlot] = useState<HTMLElement | null>(null);

  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(() => new Set(foldersAbove(path)));
  const [action, setAction] = useState<TreeAction | null>(null);
  const [isFinding, setIsFinding] = useState(false);
  const [lost, setLost] = useState<LostEdits | null>(null);
  const treeHandle = useRef<FileTreeHandle | null>(null);

  const { username: owner, name } = repo;
  const ref = useMemo(() => ({ owner, name }), [owner, name]);
  const hrefFor = useCallback((target: string) => editHref(ref, target), [ref]);

  useEffect(() => {
    document.title = editTitle(path, { username: owner, name });
  }, [path, owner, name]);

  useEffect(() => setIsSidebarOpen(localStorage.getItem(SIDEBAR_KEY) !== 'hidden'), []);
  const toggleSidebar = () => {
    localStorage.setItem(SIDEBAR_KEY, isSidebarOpen ? 'hidden' : 'shown');
    setIsSidebarOpen(!isSidebarOpen);
  };

  useEffect(() => {
    if (!connection) return;
    connection.onLostEdits = setLost;
    // The user went to another page of the app, where this one can't show a dialog any more.
    return () => {
      connection.onLostEdits = announceLostEdits;
    };
  }, [connection]);

  const openFoldersOf = useCallback((target: string) => {
    setOpenFolders((now) => {
      const missing = foldersAbove(target).filter((folder) => !now.has(folder));
      return missing.length ? new Set([...Array.from(now), ...missing]) : now;
    });
  }, []);
  useEffect(() => openFoldersOf(path), [openFoldersOf, path]);
  const toggleFolder = useCallback((folder: string, isOpen: boolean) => {
    setOpenFolders((now) => {
      const next = new Set(now);
      if (isOpen) next.add(folder);
      else next.delete(folder);
      return next;
    });
  }, []);

  /** Switches to another file, unless the user prefers to stay because of unsaved text. */
  const openFile = (target: string) => {
    setIsDrawerOpen(false);
    // Not `path`: after fast clicks that is still an earlier one.
    if (target === pathFromEditUrl(window.location.pathname)) {
      if (state.status === 'missing' || state.status === 'failed') retry();
      return;
    }
    if (mayLeave()) window.history.pushState(null, '', hrefFor(target));
  };

  /** Follows the open file to its new name. Nothing is left behind, so nothing is asked. */
  const followTo = useCallback(
    (target: string) => {
      const memory = memories.current.get(path);
      if (memory) {
        memory.takeFocus = !!document.activeElement?.closest('.monaco-editor');
        memories.current.set(target, memory);
        memories.current.delete(path);
      }
      window.history.replaceState(null, '', hrefFor(target));
    },
    [path, hrefFor]
  );
  const onMoved = useCallback(
    (target: string) => {
      followTo(target);
      toast({ title: 'File renamed', description: `${path} is now ${target}.` });
    },
    [followTo, toast, path]
  );

  const onChanged = ({ kind, entry }: EntryChange, newPath: string | null) => {
    toast({ title: 'Committed', description: newPath ? `Renamed ${entry.path} to ${newPath}` : `Deleted ${entry.path}` });
    if (newPath) setOpenFolders((now) => new Set(Array.from(now, (folder) => moved(folder, entry.path, newPath))));
    const open = pathFromEditUrl(window.location.pathname);
    if (!isWithin(open, entry.path)) return;
    if (kind === 'delete') setDeleted();
    else followTo(moved(open, entry.path, newPath!));
  };

  const { entries } = list;
  const myId = repo.user?.id;
  const editing = useMemo(
    () => whoEdits(list.claims.filter(({ userId }) => userId !== myId), writers, entries ?? []),
    [list.claims, myId, writers, entries]
  );
  // What the open file says about itself is newer than what the database was last asked.
  const drafts = useMemo(() => {
    const isListed = list.drafts.some((draft) => draft.path === path);
    if (state.status !== 'open' || isListed === editorState.changed) return list.drafts;
    return editorState.changed ? [...list.drafts, { path, editors: [] }] : list.drafts.filter((draft) => draft.path !== path);
  }, [list.drafts, path, state.status, editorState.changed]);

  const filePaths = useMemo(
    () => (entries ?? []).flatMap((entry) => (entry.type === 'file' ? [entry.path] : [])).sort((a, b) => a.localeCompare(b)),
    [entries]
  );
  const find = () => {
    setIsDrawerOpen(false);
    setIsFinding(true);
  };
  useFileFinderShortcut(find, filePaths.length > 0);

  const canChange = repo.canWrite && !(list.closed ?? repo.closed) && !!entries;
  const panel = {
    list,
    tree: useMemo(() => buildTree(entries ?? []), [entries]),
    open: openFolders,
    onToggle: toggleFolder,
    current: path,
    activity: useMemo(() => activityByPath(editing, drafts), [editing, drafts]),
    hrefFor,
    onOpenFile: openFile,
    onAction: canChange ? setAction : undefined,
    onFind: find,
    onRetry: () => connection?.files.retry(),
    treeHandle,
  };

  const memoryOf = (target: string) => {
    const memory = memories.current.get(target) ?? { message: '', place: null, takeFocus: false, editor: null };
    memories.current.set(target, memory);
    return memory;
  };

  return (
    // The header of the app takes 4rem.
    <main className="flex h-[calc(100dvh-4rem)] min-h-[26rem]">
      {isSidebarOpen && (
        <nav id="editor-files" aria-label="Files" className="hidden w-64 shrink-0 flex-col border-r bg-muted/20 md:flex lg:w-72">
          <FilesPanel {...panel} />
        </nav>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b px-2 py-1.5 sm:pr-4">
          <Button
            variant="ghost"
            size="icon"
            className="hidden h-8 w-8 shrink-0 md:inline-flex"
            aria-label="Files"
            title={isSidebarOpen ? 'Hide files' : 'Show files'}
            aria-expanded={isSidebarOpen}
            aria-controls={isSidebarOpen ? 'editor-files' : undefined}
            onClick={toggleSidebar}
          >
            <PanelLeft className="h-4 w-4" aria-hidden />
          </Button>
          <Dialog open={isDrawerOpen} onOpenChange={setIsDrawerOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 shrink-0 gap-1.5 px-2.5 md:hidden">
                <FolderTree className="h-4 w-4" aria-hidden />
                Files
              </Button>
            </DialogTrigger>
            <DialogPortal>
              <DialogOverlay className="md:hidden" />
              <DialogPrimitive.Content
                aria-describedby={undefined}
                className="fixed inset-y-0 left-0 z-50 flex w-[85vw] max-w-sm flex-col border-r bg-background shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left md:hidden"
              >
                <DialogPrimitive.Title className="sr-only">Files</DialogPrimitive.Title>
                <FilesPanel {...panel} roomy onClose={() => setIsDrawerOpen(false)} />
              </DialogPrimitive.Content>
            </DialogPortal>
          </Dialog>

          <Button
            variant="ghost"
            size="icon"
            className={cn('h-9 w-9 shrink-0', isSidebarOpen && 'md:hidden')}
            aria-label="Go to file"
            title="Go to file (Ctrl/Cmd+P)"
            onClick={find}
          >
            <Search className="h-4 w-4" aria-hidden />
          </Button>

          {/* If there is little room, the name of the file is the last to be shortened. */}
          <h1 className="flex min-w-0 flex-1 basis-40 whitespace-pre text-sm" title={path}>
            <Link href={repoHref(ref)} className="min-w-6 shrink-[1000] truncate text-muted-foreground hover:text-foreground hover:underline">
              {owner}/{name}
            </Link>
            <span className="text-muted-foreground"> / </span>
            {folderOf(path) && <span className="min-w-0 shrink-[100] truncate font-semibold">{folderOf(path)}/</span>}
            <span className="max-w-[70%] shrink-0 truncate font-semibold">{nameOf(path)}</span>
          </h1>
          <div ref={setPeopleSlot} className="empty:hidden" />
          <div className="hidden items-center sm:flex" role="group" aria-label="Font size">
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Smaller text" disabled={fontSize <= 12} onClick={() => setFontSize(fontSize - 1)}>
              <Minus className="h-4 w-4" aria-hidden />
            </Button>
            <span className="w-6 text-center text-xs text-muted-foreground">{fontSize}</span>
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Larger text" disabled={fontSize >= 24} onClick={() => setFontSize(fontSize + 1)}>
              <Plus className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </div>

        {state.status === 'open' ? (
          <FileEditor
            key={path}
            repo={repo}
            connection={connection}
            monaco={monaco}
            file={state.file}
            memory={memoryOf(path)}
            fontSize={fontSize}
            peopleSlot={peopleSlot}
            onState={setEditorState}
            onMoved={onMoved}
          />
        ) : state.status === 'loading' ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Opening {path}…
          </p>
        ) : state.status === 'missing' ? (
          <Message title={state.deletedHere ? 'You deleted this file' : 'This file doesn’t exist any more'}>
            <p>
              {state.now ? `${path} was renamed to ${state.now}.` : `${path} is not in the latest commit.`} Earlier versions are in
              the history.
            </p>
            {state.now ? (
              <Button size="sm" onClick={() => openFile(state.now!)}>
                Open {state.now}
              </Button>
            ) : (
              <p>Choose another file from the list.</p>
            )}
          </Message>
        ) : (
          <Message title="The file could not be opened">
            <p>{state.message}</p>
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          </Message>
        )}
      </div>

      <FileFinder
        open={isFinding}
        onOpenChange={setIsFinding}
        paths={filePaths}
        onSelect={openFile}
        onSelected={() => {
          // Still being loaded, unless it was open already or the user chose to stay.
          const memory = memoryOf(pathFromEditUrl(window.location.pathname));
          if (memory.editor) memory.editor.focus();
          else memory.takeFocus = true;
        }}
      />
      <FileActionDialog
        repo={ref}
        action={action?.kind === 'create' ? action : null}
        baseCommitId={list.commitId ?? undefined}
        onClose={() => setAction(null)}
        onReload={() => connection?.check()}
        onDone={async (done, created, commitId) => {
          await connection?.files.follow(commitId);
          if (!created || done.kind !== 'create') return;
          openFoldersOf(done.type === 'dir' ? `${created}/` : created);
          if (done.type === 'file') openFile(created);
        }}
      />
      <ChangeDialog
        connection={connection}
        change={action && action.kind !== 'create' ? action : null}
        editedHere={action && action.kind !== 'create' && editorState.changed && isWithin(path, action.entry.path) ? path : null}
        drafts={list.drafts}
        myId={myId}
        onClose={() => setAction(null)}
        onDone={onChanged}
        returnFocus={() => treeHandle.current?.focus()}
      />
      <LostEditsDialog lost={lost} onClose={() => setLost(null)} />
    </main>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground [overflow-wrap:anywhere]">
      <h2 className="text-lg font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}
