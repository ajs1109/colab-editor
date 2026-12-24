'use client';

import { Minus, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import ConfirmDialog from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/use-toast';
import { type CollabUser, type CommitOutcome, type FileSessionView, describeStatus, toFileVersion } from '@/lib/collab';
import { useCodeEditorStore } from '@/stores/useCodeEditorStore';
import {
  type MonacoState,
  useFileSession,
  useLeaveWarning,
  useLinkWarning,
  usePeople,
} from '../_lib/hooks';
import { listNames } from '../_lib/names';
import type { EditRepo, LoadedFile, RepoConnection } from '../_lib/repo-connection';
import { CodeEditor } from './CodeEditor';
import { ConflictDialog } from './ConflictDialog';
import { GoneFile } from './GoneFile';
import { PeopleHere } from './PeopleHere';
import { SaveStatus } from './SaveStatus';

interface FileEditorProps {
  repo: EditRepo;
  connection: RepoConnection | null;
  monaco: MonacoState;
  file: LoadedFile;
}

/** Edits one file. Mount it with the path as its key. */
export function FileEditor({ repo, connection, monaco, file }: FileEditorProps) {
  const open = useFileSession(connection, file);
  const session = open?.session;
  const view = open?.view;
  const { toast } = useToast();
  const { fontSize, setFontSize } = useCodeEditorStore();
  const [message, setMessage] = useState('');
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);
  const committedText = useMemo(() => toFileVersion(file.content, null, '').text, [file.content]);
  const errorId = useId();

  const repoHref = `/${encodeURIComponent(repo.username)}/${encodeURIComponent(repo.name)}`;
  const fileName = file.path.split('/').pop()!;
  const myId = repo.user?.id;

  const people = usePeople(view?.people.map(({ id }) => id) ?? []);
  const nameOf = useCallback(({ id }: CollabUser) => people.get(id)?.name ?? 'Someone', [people]);

  useLeaveWarning(!!view?.unsafe);
  useLinkWarning(!!view && losesTextOnLeaving(view));

  const report = (outcome: CommitOutcome | null) => {
    if (outcome === 'committed') {
      setMessage('');
      toast({ title: 'Changes committed', description: `Saved ${file.path}` });
    } else if (outcome === 'unchanged') {
      setMessage('');
      toast({ title: 'Nothing to commit', description: 'The file is the same as in the latest commit.' });
    }
  };

  const canCommit = !!view && !view.lock && !view.committing && !view.conflict;
  const commitMessage = message.trim() || `Update ${file.path}`;
  const commit = async () => {
    if (!session || !canCommit) return;
    if (!view.changed) return report('unchanged');
    report(await session.commit(commitMessage));
  };

  // On the window, because Ctrl/Cmd+S should also work from the message field.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      if (!event.repeat) void commitRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => session?.onNotice((description) => toast({ title: 'New commit', description })), [session, toast]);

  // Whoever was committing has to decide now; anyone else when it suits them.
  const conflict = view?.conflict ?? null;
  useEffect(() => setIsReviewing(conflict?.cause === 'commit'), [conflict]);

  const mayEdit = repo.canWrite && view?.lock !== 'closed' && view?.lock !== 'too_large' && !view?.gone;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2 sm:px-4">
        <h1 className="min-w-0 flex-1 basis-48 truncate text-sm" title={file.path}>
          <Link href={repoHref} className="text-muted-foreground hover:text-foreground hover:underline">
            {repo.username}/{repo.name}
          </Link>
          <span className="text-muted-foreground"> / </span>
          <span className="font-semibold">{file.path}</span>
        </h1>
        {view && !view.gone && <PeopleHere people={view.people} known={people} myId={myId} connected={view.status.connected} />}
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

      {view?.gone ? (
        <GoneFile path={file.path} gone={view.gone} repoHref={repoHref} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/40 px-3 py-2 sm:px-4">
            <SaveStatus status={view ? describeStatus(view) : { tone: 'busy', label: 'Opening…', canRetry: false }} onRetry={() => session?.retry()} />
            {view?.changed && (
              <p className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
                <span className="truncate" title={listNames(view.changedBy, myId) || undefined}>
                  Uncommitted changes{view.changedBy.length > 0 && ` by ${listNames(view.changedBy, myId)}`}
                </span>
                {!view.lock && (
                  <Button variant="link" size="sm" className="h-6 shrink-0 px-1 text-xs" onClick={() => setIsConfirmingDiscard(true)}>
                    Discard changes
                  </Button>
                )}
              </p>
            )}
            {mayEdit && (
              <form
                className="flex w-full gap-2 sm:ml-auto sm:w-auto"
                onSubmit={(event) => {
                  event.preventDefault();
                  void commit();
                }}
              >
                <Input
                  aria-label="Commit message"
                  className="h-9 min-w-0 flex-1 sm:w-64"
                  value={message}
                  maxLength={10_000}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder={`Update ${fileName}`}
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!canCommit || !view.changed}
                  title="Ctrl/Cmd+S"
                  aria-describedby={view?.commitError ? errorId : undefined}
                >
                  {view?.committing ? 'Committing…' : 'Commit changes'}
                </Button>
              </form>
            )}
          </div>

          {view?.commitError && (
            <Notice tone="error" id={errorId}>
              <span className="flex-1">Not committed. {view.commitError}</span>
              <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Dismiss" onClick={() => session?.dismissCommitError()}>
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </Notice>
          )}
          {conflict && !isReviewing && (
            <Notice tone="warning">
              <span className="flex-1">
                A commit from outside this editor replaced the file while it had uncommitted changes. Your version is
                kept in this tab.
              </span>
              <Button variant="outline" size="sm" className="h-7" onClick={() => setIsReviewing(true)}>
                Compare
              </Button>
            </Notice>
          )}

          <CodeEditor
            monaco={monaco}
            session={session ?? null}
            view={view ?? null}
            projectId={repo.projectId}
            path={file.path}
            fallbackText={committedText}
            fontSize={fontSize}
            nameOf={nameOf}
          />
        </>
      )}

      {conflict && view?.live && (
        <ConflictDialog
          open={isReviewing}
          onOpenChange={setIsReviewing}
          monaco={monaco.monaco}
          path={file.path}
          live={view.live}
          conflict={conflict}
          onKeepMine={async () => report(await session!.keepMine(commitMessage))}
          onDropMine={() => session!.dropMine()}
        />
      )}
      <ConfirmDialog
        open={isConfirmingDiscard}
        onOpenChange={setIsConfirmingDiscard}
        onConfirm={() => session?.discardChanges()}
        title="Discard all uncommitted changes?"
        description="This takes the file back to the latest commit for everyone who has it open, including changes other people made. You can undo it with Ctrl/Cmd+Z while you stay on this page."
        confirmText="Discard for everyone"
        confirmVariant="destructive"
      />
    </div>
  );
}

/** Going to another page stores the last edits, unless they can't be stored at the moment. */
function losesTextOnLeaving({ unsafe, status, conflict, gone }: FileSessionView) {
  const isStuck = status.state === 'offline' || status.state === 'error';
  return unsafe && (isStuck || !!conflict || !!gone?.changed);
}

function Notice({ tone, id, children }: { tone: 'error' | 'warning'; id?: string; children: React.ReactNode }) {
  const color =
    tone === 'error'
      ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100'
      : 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100';
  return (
    <div role="alert" id={id} className={`flex items-center gap-3 border-b px-3 py-2 text-sm sm:px-4 ${color}`}>
      {children}
    </div>
  );
}
