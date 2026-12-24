'use client';

import { Loader2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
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
import { errorMessage } from '@/utils/api';
import type { PendingAction } from './ProjectMenu';

const TEXT = {
  close: {
    title: 'Close this project?',
    description:
      'It becomes read-only for everyone: no commits and no live edits. Nothing is deleted, and you can reopen it at any time.',
    confirm: 'Close project',
  },
  reopen: {
    title: 'Reopen this project?',
    description: 'Members can commit and edit files again.',
    confirm: 'Reopen project',
  },
  delete: {
    title: 'Delete this project?',
    description:
      'This permanently deletes the project with all its files, history and members. It cannot be undone.',
    confirm: 'Delete project',
  },
};

interface ProjectActionDialogProps {
  action: PendingAction;
  /** Does the work. If it fails the dialog stays open and shows why. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  /** Where the focus goes afterwards; the menu that opened the dialog may be gone. */
  onReturnFocus: () => void;
}

export function ProjectActionDialog({ action, onConfirm, onClose, onReturnFocus }: ProjectActionDialogProps) {
  const [typedName, setTypedName] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { kind, project } = action;
  const text = TEXT[kind];
  const isConfirmed = kind !== 'delete' || typedName === project.name;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isConfirmed || isPending) return;
    setIsPending(true);
    setError(null);
    try {
      await onConfirm();
    } catch (failure) {
      setError(errorMessage(failure));
      setIsPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isPending && onClose()}>
      <DialogContent
        className="max-h-[90vh] w-[calc(100%-2rem)] overflow-y-auto rounded-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{text.title}</DialogTitle>
            <DialogDescription>
              <strong className="break-all font-semibold text-foreground">
                {project.owner.name}/{project.name}
              </strong>
              <br />
              {text.description}
            </DialogDescription>
          </DialogHeader>
          {kind === 'delete' && (
            <div className="grid gap-2">
              <Label htmlFor="confirm-name" className="leading-normal">
                Type <strong className="break-all">{project.name}</strong> to confirm
              </Label>
              <Input
                id="confirm-name"
                value={typedName}
                onChange={(event) => setTypedName(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={isPending}
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant={kind === 'delete' ? 'destructive' : 'default'}
              disabled={!isConfirmed || isPending}
            >
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              {text.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
