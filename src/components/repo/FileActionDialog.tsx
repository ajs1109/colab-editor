'use client';

import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { commitChanges, CommitError, type RepoChange } from '@/lib/repo-client';
import type { File as RepoFile } from '@/types/project';
import { parentOf, type RepoRef } from './paths';

export type FileAction =
  | { kind: 'create'; type: 'file' | 'dir'; folder: string }
  | { kind: 'rename'; file: RepoFile }
  | { kind: 'delete'; file: RepoFile };

interface FileActionDialogProps {
  repo: RepoRef;
  action: FileAction | null;
  /** The commit the visitor is looking at. If there is a newer one, nothing is changed. */
  baseCommitId?: string;
  onClose: () => void;
  /** Called after the commit. `path` is where the item is now, or null if it was deleted. */
  onDone: (action: FileAction, path: string | null, commitId: string) => void;
  onReload: () => void;
}

const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Creates, renames or deletes a file or folder, each as a commit of its own. */
export function FileActionDialog({ action, onClose, ...props }: FileActionDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  return (
    <Dialog open={!!action} onOpenChange={(open) => !open && !isSaving && onClose()}>
      {/* The dialog spans the window otherwise, edge to edge, on phones. */}
      <DialogContent className="max-w-[calc(100vw-2rem)] rounded-lg sm:max-w-lg">
        {action && (
          <ActionForm action={action} onClose={onClose} isSaving={isSaving} setIsSaving={setIsSaving} {...props} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ActionForm({
  repo,
  action,
  baseCommitId,
  onClose,
  onDone,
  onReload,
  isSaving,
  setIsSaving,
}: Omit<FileActionDialogProps, 'action'> & {
  action: FileAction;
  isSaving: boolean;
  setIsSaving: (saving: boolean) => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(action.kind === 'rename' ? action.file.name : '');
  // Reloading helps if the page is out of date, not against a bad name.
  const [error, setError] = useState<{ message: string; canReload: boolean } | null>(null);

  const type = action.kind === 'create' ? action.type : action.file.type;
  const kind = type === 'dir' ? 'folder' : 'file';
  const folder = action.kind === 'create' ? action.folder : parentOf(action.file.path);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;

    const newName = name.trim();
    if (action.kind !== 'delete' && (!newName || newName === '.' || newName === '..' || newName.includes('/'))) {
      setError({ message: 'Enter a name without slashes', canReload: false });
      return;
    }
    const path = action.kind === 'delete' ? null : join(folder, newName);
    let message: string;
    let change: RepoChange;
    if (action.kind === 'create') {
      message = `Create ${kind} ${path}`;
      change = { action: 'create', path: path!, type, ...(type === 'file' && { content: '' }) };
    } else if (action.kind === 'rename') {
      if (path === action.file.path) return onClose();
      message = `Rename ${action.file.path} to ${path}`;
      change = { action: 'rename', path: action.file.path, newPath: path! };
    } else {
      message = `Delete ${action.file.path}`;
      change = { action: 'delete', path: action.file.path };
    }

    setIsSaving(true);
    setError(null);
    try {
      const commitId = await commitChanges(repo.owner, repo.name, message, [change], { baseCommitId });
      toast({ title: 'Committed', description: message });
      onDone(action, path, commitId);
      onClose();
    } catch (cause) {
      const refused = cause instanceof CommitError ? cause : null;
      setError({
        message: refused?.message ?? 'Could not reach the server. Check your connection and try again.',
        canReload: refused?.status === 409 || refused?.status === 404,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const verb = { create: 'Create', rename: 'Rename', delete: 'Delete' }[action.kind];
  const busyVerb = { create: 'Creating…', rename: 'Renaming…', delete: 'Deleting…' }[action.kind];

  return (
    <form onSubmit={submit} className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle>{action.kind === 'create' ? `New ${kind}` : `${verb} ${kind}`}</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {action.kind === 'create' && (
            <>Created in {folder ? <b className="font-medium">{folder}</b> : 'the top folder'} and recorded as a new commit.</>
          )}
          {action.kind === 'rename' && (
            <>
              Renames <b className="font-medium">{action.file.path}</b> in a new commit.
            </>
          )}
          {action.kind === 'delete' && (
            <>
              Deletes <b className="font-medium">{action.file.path}</b>
              {type === 'dir' && ' and everything in it'} in a new commit. Earlier versions stay in the history.
            </>
          )}
        </DialogDescription>
      </DialogHeader>
      {action.kind !== 'delete' && (
        <div className="grid gap-2">
          <Label htmlFor="file-action-name">Name</Label>
          <Input
            id="file-action-name"
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={kind === 'folder' ? 'src' : 'index.ts'}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={!!error && !error.canReload}
            aria-describedby={error ? 'file-action-error' : undefined}
          />
        </div>
      )}
      {error && (
        <div
          id="file-action-error"
          role="alert"
          className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300"
        >
          {error.message}
          {error.canReload && (
            <button
              type="button"
              className="ml-2 font-medium underline underline-offset-2"
              onClick={() => {
                onReload();
                // A new item can still be created; an existing one may be gone or different.
                if (action.kind === 'create') setError(null);
                else onClose();
              }}
            >
              Reload files
            </button>
          )}
        </div>
      )}
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>
          Cancel
        </Button>
        <Button type="submit" variant={action.kind === 'delete' ? 'destructive' : 'default'} disabled={isSaving}>
          {isSaving ? busyVerb : verb}
        </Button>
      </DialogFooter>
    </form>
  );
}
