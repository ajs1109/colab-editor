import { type FormEvent, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Draft } from '@/components/repo/activity';
import { CommitError } from '@/lib/repo-client';
import { listNames } from '../_lib/names';
import type { RepoConnection } from '../_lib/repo-connection';
import { type TreeEntry, folderOf, nameOf } from '../_lib/tree';

export interface EntryChange {
  kind: 'rename' | 'delete';
  entry: TreeEntry;
}

interface ChangeDialogProps {
  connection: RepoConnection | null;
  change: EntryChange | null;
  /** The open file, if it is concerned and has uncommitted edits. */
  editedHere: string | null;
  drafts: Draft[];
  myId?: string;
  onClose: () => void;
  /** After the commit. `newPath` is null for a deletion. */
  onDone: (change: EntryChange, newPath: string | null) => void;
  /** Once the dialog is gone. The row it was opened from may be, too. */
  returnFocus: () => void;
}

/**
 * Renames or deletes a file or folder. Unlike FileActionDialog of the repository page, it knows
 * about live edits: those in the open file are taken along when it is renamed, and the user is
 * asked about those in other files.
 */
export function ChangeDialog({ change, onClose, returnFocus, ...props }: ChangeDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  return (
    <Dialog open={!!change} onOpenChange={(open) => !open && !isSaving && onClose()}>
      <DialogContent
        className="max-w-[calc(100vw-2rem)] rounded-lg sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          const input = (event.target as HTMLElement).querySelector('input');
          if (!input) return;
          event.preventDefault();
          input.focus();
          // Up to the extension, as that usually stays.
          const dot = change?.entry.type === 'file' ? input.value.lastIndexOf('.') : 0;
          input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        {change && <ChangeForm change={change} onClose={onClose} isSaving={isSaving} setIsSaving={setIsSaving} {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function ChangeForm({
  connection,
  change,
  editedHere,
  drafts,
  myId,
  onClose,
  onDone,
  isSaving,
  setIsSaving,
}: Omit<ChangeDialogProps, 'change' | 'returnFocus'> & {
  change: EntryChange;
  isSaving: boolean;
  setIsSaving: (saving: boolean) => void;
}) {
  const { path, type } = change.entry;
  const isRename = change.kind === 'rename';
  const kind = type === 'dir' ? 'folder' : 'file';
  const [name, setName] = useState(nameOf(path));
  const [error, setError] = useState<string | null>(null);
  /** Files with live edits that would be lost. The server found them, so the list is complete. */
  const [endangered, setEndangered] = useState<string[] | null>(null);
  const editorsOf = (file: string) => drafts.find((draft) => draft.path === file)?.editors ?? [];
  const id = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving || !connection) return;
    const newName = name.trim();
    if (isRename && (!newName || newName === '.' || newName === '..' || newName.includes('/'))) {
      return setError('Enter a name without slashes');
    }
    const folder = folderOf(path);
    const newPath = isRename ? (folder ? `${folder}/${newName}` : newName) : null;
    if (newPath === path) return onClose();

    setIsSaving(true);
    setError(null);
    try {
      await connection.moveOrDelete(path, newPath, { force: !!endangered });
      onDone(change, newPath);
      onClose();
    } catch (cause) {
      const refused = cause instanceof CommitError ? cause : null;
      if (refused?.code === 'live_edits') {
        void connection.files.loadDrafts(); // for the names
        setEndangered(refused.paths);
      } else if (refused?.code === 'stale_parent' || refused?.code === 'stale_generation') {
        connection.check();
        setError('Someone else committed in the meantime. The files are being updated: check them, then try again.');
      } else {
        setError(cause instanceof TypeError ? 'Could not reach the server. Check your connection and try again.' : (cause as Error).message);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const verb = isRename ? 'Rename' : 'Delete';
  return (
    <form onSubmit={submit} className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle>
          {verb} {kind}
        </DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {isRename ? 'Renames' : 'Deletes'} <b className="font-medium">{path}</b>
          {!isRename && type === 'dir' && ' and everything in it'} in a new commit.
          {!isRename && ' Earlier versions stay in the history.'}
        </DialogDescription>
      </DialogHeader>
      {isRename && (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input
            id={`${id}-name`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          {editedHere && (
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
              The uncommitted edits in {editedHere} are committed along with it.
            </p>
          )}
        </div>
      )}
      {endangered && (
        <div role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-950 dark:text-amber-100">
          <p className="font-medium">
            {endangered.length === 1 ? 'This file has' : 'These files have'} uncommitted edits, which would be lost for everyone:
          </p>
          <ul className="mt-1 max-h-40 list-none space-y-0.5 overflow-y-auto">
            {endangered.map((file) => (
              <li key={file} className="[overflow-wrap:anywhere]">
                {file}
                {editorsOf(file).length > 0 && ` (${listNames(editorsOf(file), myId)})`}
              </li>
            ))}
          </ul>
          <p className="mt-1">To keep them, cancel and commit those files first.</p>
        </div>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>
          Cancel
        </Button>
        <Button type="submit" variant={isRename && !endangered ? 'default' : 'destructive'} disabled={isSaving}>
          {isSaving ? (isRename ? 'Renaming…' : 'Deleting…') : endangered ? `${verb} and lose the edits` : verb}
        </Button>
      </DialogFooter>
    </form>
  );
}
