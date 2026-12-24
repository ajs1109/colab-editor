'use client';

import { X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ConfirmDialog from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/use-toast';
import { type CollabUser, type CommitOutcome, type FileSessionView, describeStatus, toFileVersion } from '@/lib/collab';
import { type MonacoState, useFileSession, useLeaveWarning, usePeople } from '../_lib/hooks';
import { listNames } from '../_lib/names';
import type { EditRepo, LoadedFile, RepoConnection } from '../_lib/repo-connection';
import { CodeEditor, type FileMemory } from './CodeEditor';
import { ConflictDialog } from './ConflictDialog';
import { GoneFile } from './GoneFile';
import { PeopleHere } from './PeopleHere';
import { SaveStatus } from './SaveStatus';

interface FileEditorProps {
  repo: EditRepo;
  connection: RepoConnection | null;
  monaco: MonacoState;
  file: LoadedFile;
  memory: FileMemory;
  fontSize: number;
  /** Where to show who is here: in the header of the page, which stays when files are switched. */
  peopleSlot: HTMLElement | null;
  /** Both false once the file is closed. */
  onState: (state: FileEditorState) => void;
  /** The file has another name now, and nothing would be lost by going there. */
  onMoved: (path: string) => void;
}

export interface FileEditorState {
  /** Has uncommitted edits, by anyone. */
  changed: boolean;
  /** What to ask before leaving the file, if anything. */
  question: string | null;
}

export const NO_STATE: FileEditorState = { changed: false, question: null };

/** Edits one file. Mount it with the path as its key. */
export function FileEditor({ repo, connection, monaco, file, memory, fontSize, peopleSlot, onState, onMoved }: FileEditorProps) {
  const open = useFileSession(connection, file);
  const session = open?.session;
  const view = open?.view;
  const { toast } = useToast();
  const [message, setMessage] = useState(memory.message);
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false);
  const [isStartingOver, setIsStartingOver] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);
  const committedText = useMemo(() => toFileVersion(file.content, null, '').text, [file.content]);
  const errorId = useId();

  const fileName = file.path.split('/').pop()!;
  const myId = repo.user?.id;

  const people = usePeople(view?.people.map(({ id }) => id) ?? []);
  const nameOf = useCallback(({ id }: CollabUser) => people.get(id)?.name ?? 'Someone', [people]);

  useLeaveWarning(!!view?.unsafe);
  const question = view ? questionBeforeLeaving(view) : null;
  const changed = !!view?.changed;
  useEffect(() => onState({ changed, question }), [onState, changed, question]);
  useEffect(() => () => onState(NO_STATE), [onState]);
  useEffect(() => void (memory.message = message), [memory, message]);

  // Renamed, by someone else or in another tab. If their commit has our text, just go along.
  const gone = view?.gone ?? null;
  const [newPath, setNewPath] = useState<string | null>(null);
  useEffect(() => {
    setNewPath(null);
    if (!gone || !connection) return;
    let isCurrent = true;
    connection.findRenamed(file.path).then(
      (now) => {
        if (!isCurrent || !now) return;
        if (!gone.changed || toFileVersion(now.content, null, '').text === gone.text) onMoved(now.path);
        else setNewPath(now.path);
      },
      () => {} // the text is there to be copied, and the file can be found by hand
    );
    return () => {
      isCurrent = false;
    };
  }, [gone, connection, file.path, onMoved]);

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
      {peopleSlot &&
        view &&
        !gone &&
        createPortal(
          <PeopleHere people={view.people} known={people} myId={myId} connected={view.status.connected} />,
          peopleSlot
        )}

      {gone ? (
        <GoneFile path={file.path} gone={gone} repo={repo} newPath={newPath} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-muted/40 px-3 py-2 sm:px-4">
            <SaveStatus status={view ? describeStatus(view) : { tone: 'busy', label: 'Opening…', canRetry: false }} onRetry={() => session?.retry()} onStartOver={() => setIsStartingOver(true)} />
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
            memory={memory}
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
      <ConfirmDialog
        open={isStartingOver}
        onOpenChange={setIsStartingOver}
        onConfirm={() =>
          session?.startOver().catch((error: Error) =>
            toast({ variant: 'destructive', title: 'Could not start over', description: error.message })
          )
        }
        title="Go back to the latest commit?"
        description="The stored edits of this file can’t be read any more. Starting over removes them for everyone. If someone still has the file open, they can copy their text first."
        confirmText="Start over for everyone"
        confirmVariant="destructive"
      />
    </div>
  );
}

/**
 * Leaving a file stores its last edits, so there is nothing to ask, unless they can't be stored
 * at the moment or there is text that only this tab has.
 */
function questionBeforeLeaving({ unsafe, status, lock, conflict, gone, committing }: FileSessionView): string | null {
  if (committing) return 'The commit isn’t finished, and you wouldn’t see whether it worked. Leave this file anyway?';
  const isStuck = status.state === 'offline' || status.state === 'error' || !!lock;
  return unsafe && (isStuck || !!conflict || !!gone?.changed)
    ? 'Some of your edits aren’t saved and would be lost. Leave this file anyway?'
    : null;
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
