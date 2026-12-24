'use client';

import { Loader2, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { errorMessage } from '@/utils/api';
import { saveProfile } from '@/utils/users';
import { UsernameField } from './setup/UsernameField';
import { useUsernameCheck } from './setup/useUsernameCheck';
import { normalizeUsername } from './setup/username';

interface RenameDialogProps {
  current: string;
  onRenamed: (name: string) => void;
}

export function RenameDialog({ current, onRenamed }: RenameDialogProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          Change username
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] w-[calc(100%-2rem)] overflow-y-auto rounded-lg">
        <RenameForm
          current={current}
          onCancel={() => setOpen(false)}
          onRenamed={(name) => {
            setOpen(false);
            onRenamed(name);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({ current, onRenamed, onCancel }: RenameDialogProps & { onCancel: () => void }) {
  const [input, setInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const name = normalizeUsername(input);
  const { check, reject, canSubmit } = useUsernameCheck(name === current ? '' : name);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isSaving) return;
    setIsSaving(true);
    try {
      await saveProfile({ name });
      onRenamed(name);
    } catch (error) {
      reject(errorMessage(error));
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Change your username</DialogTitle>
        <DialogDescription>
          You are <strong className="text-foreground">{current}</strong> at the moment.
        </DialogDescription>
      </DialogHeader>
      <div className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <div className="min-w-0 space-y-2">
          <p className="font-medium">The addresses of your profile and all your repositories change.</p>
          <p className="break-words">
            /{current}/… becomes /{canSubmit ? name : 'new-name'}/…
          </p>
          <p>
            Old links lead to the new address, but only until someone else takes your old username. Nobody can
            for the first 90 days, and you can change back.
          </p>
        </div>
      </div>
      <UsernameField
        id="new-username"
        label="New username"
        value={input}
        onChange={setInput}
        check={check}
        current={current}
        disabled={isSaving}
      />
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" onClick={onCancel} disabled={isSaving}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSubmit || isSaving}>
          {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
          Change username
        </Button>
      </DialogFooter>
    </form>
  );
}
