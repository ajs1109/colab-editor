'use client';

import { Archive, ChevronRight, FilePlus2, FolderSearch, History, Inbox, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import type { Draft, Person } from '@/components/repo/activity';
import { CommitBar } from '@/components/repo/CommitBar';
import { DownloadZip } from '@/components/repo/DownloadZip';
import { FileActionDialog, type FileAction } from '@/components/repo/FileActionDialog';
import { FileExplorer, followInPage } from '@/components/repo/FileExplorer';
import { FileFinder, useFileFinderShortcut } from '@/components/repo/FileFinder';
import { FileViewer } from '@/components/repo/FileViewer';
import { splitMessage } from '@/components/repo/history';
import { EditingNow, FileActivity, NewCommits } from '@/components/repo/LiveActivity';
import {
  cleanPath,
  commitHref,
  locate,
  parentOf,
  pathFromTreeUrl,
  pathHref,
  type RepoRef,
  shortId,
} from '@/components/repo/paths';
import { useLiveRepository } from '@/components/repo/useLiveRepository';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { CommitSummary } from '@/server/commits';
import type { File as RepoFile } from '@/types/project';

interface ContentProps {
  repo: RepoRef;
  files: RepoFile[];
  /** The commit `files` were read at; null if the repository has none yet. */
  commit: CommitSummary | null;
  /** Set on /tree/<commit>, where the repository is shown as it was. */
  atCommit?: { isLatest: boolean };
  canWrite: boolean;
  isClosed: boolean;
  projectId: string;
  isSignedIn: boolean;
  /** Everyone who can edit the files. */
  writers: Person[];
  /** Live edits of the latest version that nobody has committed. */
  drafts: Draft[];
  /** The README of the top folder, rendered. */
  readme: ReactNode;
}

/**
 * The files of a repository: a folder, or an open file with its folder beside it.
 *
 * What is open is in the URL (?path= at the latest version, /tree/<commit>/<path> at a
 * commit). All file names are already here, so moving around only changes the URL.
 */
export default function Content({
  repo,
  files,
  commit,
  atCommit,
  canWrite,
  isClosed,
  projectId,
  isSignedIn,
  writers,
  drafts,
  readme,
}: ContentProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  const [action, setAction] = useState<FileAction | null>(null);
  const [isRefreshing, startRefresh] = useTransition();
  const [isFinding, setIsFinding] = useState(false);
  const filePaths = useMemo(() => files.filter(({ type }) => type === 'file').map((file) => file.path), [files]);
  useFileFinderShortcut(() => setIsFinding(true), filePaths.length > 0);
  const live = useLiveRepository({ projectId, isLive: isSignedIn && !atCommit, files, writers, drafts });
  const [dismissedSeq, setDismissedSeq] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  // The visitor's own commit, until the files as of it have arrived.
  const [ownCommit, setOwnCommit] = useState<{ id: string; after?: string } | null>(null);
  const baseCommitId = ownCommit && ownCommit.after === commit?.id ? ownCommit.id : commit?.id;

  const path = atCommit ? pathFromTreeUrl(pathname) : cleanPath(searchParams?.get('path') ?? '');
  const location = useMemo(() => locate(files, path), [files, path]);
  const folder = location.kind === 'folder' ? path : parentOf(path);
  const canEdit = canWrite && !isClosed && !atCommit;

  const hrefFor = (target: string) => pathHref(repo, target, atCommit && commit?.id);
  const refresh = () => startRefresh(() => router.refresh());
  const open = (target: string) => {
    // Changing the URL would cancel a refresh that is under way, so then ask the server.
    if (isRefreshing) startRefresh(() => router.push(hrefFor(target)));
    // Next keeps usePathname and useSearchParams in step with this, also on Back.
    else window.history.pushState(null, '', hrefFor(target));
  };

  const shownPath = useRef(path);
  useEffect(() => {
    if (shownPath.current === path) return;
    shownPath.current = path;
    // The link that was followed may be gone, and with it the keyboard focus.
    if (document.activeElement === document.body) top.current?.focus({ preventScroll: true });
    if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView();
  }, [path]);

  const handleDone = (done: FileAction, newPath: string | null, commitId: string) => {
    setOwnCommit({ id: commitId, after: commit?.id });
    if (done.kind !== 'create') {
      const old = done.file.path;
      // Follow an open file, or folder, that was renamed or deleted.
      if (path === old || path.startsWith(`${old}/`)) {
        const target = newPath === null ? parentOf(old) : newPath + path.slice(old.length);
        startRefresh(() => router.replace(hrefFor(target)));
        return;
      }
    }
    refresh();
  };

  // Not for the visitor's own commit from here, which the page is already catching up with.
  const newCommit =
    live.newest &&
    live.newest.seq > Math.max(commit?.seq ?? 0, dismissedSeq) &&
    live.newest.id !== ownCommit?.id &&
    !atCommit && !action && !isRefreshing
      ? live.newest
      : null;

  const fileActivity = location.kind === 'file' && live.activity.get(path);

  const explorer = {
    files,
    folder,
    hrefFor,
    onOpen: open,
    onFind: () => setIsFinding(true),
    activity: live.activity,
    onAction: canEdit ? setAction : undefined,
    onRefresh: atCommit ? undefined : refresh,
    isRefreshing,
  };

  return (
    <main className="container space-y-4 px-4 py-6 sm:px-8">
      {isClosed && !atCommit && (
        <Notice icon={Archive}>This repository is closed. Its files can be read but not changed.</Notice>
      )}
      {atCommit && commit && (
        <Notice
          icon={History}
          action={
            <Button variant="outline" size="sm" asChild>
              <Link href={pathHref(repo, path)}>Go to latest version</Link>
            </Button>
          }
        >
          {atCommit.isLatest ? 'You are viewing the latest commit, ' : 'You are viewing the repository as it was at commit '}
          <Link href={commitHref(repo, commit.id)} className="font-mono font-medium underline underline-offset-2">
            {shortId(commit.id)}
          </Link>{' '}
          <span className="[overflow-wrap:anywhere]">“{splitMessage(commit.message).title}”</span>. It is read-only.
        </Notice>
      )}

      <div ref={top} tabIndex={-1} className="scroll-mt-20 space-y-4 outline-none">
        {path && (
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <Breadcrumbs repo={repo} path={path} hrefFor={hrefFor} onOpen={open} />
            {fileActivity && <FileActivity activity={fileActivity} />}
          </div>
        )}

        {location.kind === 'missing' ? (
          isRefreshing ? (
            <Skeleton className="h-64 w-full" />
          ) : (
            <Empty icon={FolderSearch} title="Nothing here">
              <p className="[overflow-wrap:anywhere]">
                <b className="font-medium text-foreground">{path}</b> doesn’t exist{' '}
                {atCommit ? 'at this commit' : 'in the latest version'}. It may have been renamed or deleted.
              </p>
              <Button variant="outline" size="sm" asChild>
                <a href={hrefFor('')} onClick={(event) => followInPage(event, () => open(''))}>
                  All files
                </a>
              </Button>
            </Empty>
          )
        ) : location.kind === 'file' ? (
          <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)] xl:grid-cols-[20rem_minmax(0,1fr)]">
            {/* On small screens the breadcrumbs lead back to the folder. */}
            <FileExplorer {...explorer} selectedPath={path} compact className="hidden self-start lg:block" />
            <Button variant="outline" size="sm" className="justify-self-start lg:hidden" onClick={() => setIsFinding(true)}>
              <Search className="mr-1.5 h-4 w-4" aria-hidden />
              Go to file
            </Button>
            <FileViewer
              file={location.file}
              repo={repo}
              commitId={commit?.id}
              onDelete={canEdit ? () => setAction({ kind: 'delete', file: location.file }) : undefined}
            />
          </div>
        ) : (
          <>
            {commit && <CommitBar repo={repo} commit={commit} />}
            {files.length ? (
              <FileExplorer
                {...explorer}
                tools={
                  <>
                    <EditingNow editing={live.editing} onOpen={open} />
                    {commit && (
                      <DownloadZip repo={repo} commitId={commit.id} label="responsive" variant="ghost" size="sm" className="h-9 px-2.5" />
                    )}
                  </>
                }
              />
            ) : (
              <Empty icon={Inbox} title={atCommit ? 'No files at this commit' : 'This repository has no files yet'}>
                {canEdit ? (
                  <>
                    <p>
                      Create a first file. One named <code className="rounded bg-muted px-1">README.md</code> is shown on
                      this page.
                    </p>
                    <Button size="sm" onClick={() => setAction({ kind: 'create', type: 'file', folder: '' })}>
                      <FilePlus2 className="mr-1.5 h-4 w-4" aria-hidden />
                      New file
                    </Button>
                  </>
                ) : (
                  !atCommit && <p>Files will show up here once someone adds them.</p>
                )}
              </Empty>
            )}
            {!path && readme}
          </>
        )}
      </div>

      <div role="status">
        {newCommit && (
          <NewCommits by={newCommit.by} onRefresh={refresh} onDismiss={() => setDismissedSeq(newCommit.seq)} />
        )}
      </div>

      <FileFinder
        open={isFinding}
        onOpenChange={setIsFinding}
        paths={filePaths}
        onSelect={open}
        onSelected={() => top.current?.focus({ preventScroll: true })}
      />
      <FileActionDialog
        repo={repo}
        action={action}
        baseCommitId={baseCommitId}
        onClose={() => setAction(null)}
        onDone={handleDone}
        onReload={refresh}
      />
    </main>
  );
}

function Breadcrumbs({
  repo,
  path,
  hrefFor,
  onOpen,
}: {
  repo: RepoRef;
  path: string;
  hrefFor: (path: string) => string;
  onOpen: (path: string) => void;
}) {
  const parts = path.split('/');
  const crumbs = [{ name: repo.name, path: '' }, ...parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))];
  return (
    <nav aria-label="Path" className="text-sm">
      <ol className="flex list-none flex-wrap items-center gap-x-1 gap-y-1.5">
        {crumbs.map((crumb, i) => (
          <Fragment key={crumb.path}>
            {i > 0 && (
              <li aria-hidden>
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              </li>
            )}
            <li className="min-w-0 [overflow-wrap:anywhere]">
              {i === crumbs.length - 1 ? (
                <span aria-current="page" className="font-medium">
                  {crumb.name}
                </span>
              ) : (
                <a
                  href={hrefFor(crumb.path)}
                  onClick={(event) => followInPage(event, () => onOpen(crumb.path))}
                  className="py-1 text-blue-600 hover:underline dark:text-blue-400"
                >
                  {crumb.name}
                </a>
              )}
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}

function Notice({ icon: Icon, action, children }: { icon: typeof Archive; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 gap-3">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
        <p className="min-w-0">{children}</p>
      </div>
      {action}
    </div>
  );
}

function Empty({ icon: Icon, title, children }: { icon: typeof Archive; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-14 text-center text-sm text-muted-foreground">
      <Icon className="h-8 w-8" aria-hidden />
      <h2 className="text-base font-medium text-foreground">{title}</h2>
      {children}
    </div>
  );
}
