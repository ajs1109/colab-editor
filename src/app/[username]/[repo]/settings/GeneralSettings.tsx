'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { validateDescription, validateProjectName } from '@/app/new-project/validation';
import ConfirmDialog from '@/components/ConfirmDialog';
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
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { apiRequest } from '@/lib/api-request';
import { ActionRow, ErrorMessage, Section } from './ui';

interface Props {
  owner: string;
  name: string;
  description: string;
  isPublic: boolean;
  closed: boolean;
  isOwner: boolean;
}

type Changes = { name?: string; description?: string; isPublic?: boolean; closed?: boolean };
type Part = 'details' | 'visibility' | 'danger';

const boxStyles = 'divide-y divide-border rounded-lg border border-border';

export function GeneralSettings({ owner, name, description, isPublic, closed, isOwner }: Props) {
  const router = useRouter();
  const { toast } = useToast();
  const api = `/api/repo/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  const [newName, setNewName] = useState(name);
  const [newDescription, setNewDescription] = useState(description);
  const [takenName, setTakenName] = useState<{ name: string; error: string } | null>(null);
  const [saving, setSaving] = useState<Part | null>(null);
  const [error, setError] = useState<{ part: Part; message: string } | null>(null);
  const [dialog, setDialog] = useState<'public' | 'close' | 'delete' | null>(null);
  const [typedName, setTypedName] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);

  const renamed = newName !== name;
  const nameError =
    (renamed && validateProjectName(newName)) || (takenName?.name === newName && takenName.error) || null;
  const descriptionError = validateDescription(newDescription);
  const changed = renamed || newDescription.trim() !== description.trim();
  const errorOf = (part: Part) => (error?.part === part ? error.message : null);

  const save = async (part: Part, changes: Changes, done: string) => {
    setSaving(part);
    setError(null);
    const result = await apiRequest<{ url: string }>('PATCH', api, changes);
    if (result.ok) {
      toast({ title: done });
      // The old address no longer works after a rename.
      if (changes.name !== undefined) router.replace(`${result.data.url}/settings`);
      router.refresh();
    } else if (result.status === 409 && changes.name !== undefined) {
      setTakenName({ name: changes.name, error: result.error });
      nameRef.current?.focus();
    } else {
      setError({ part, message: result.error });
    }
    setSaving(null);
  };

  const saveDetails = (e: FormEvent) => {
    e.preventDefault();
    if (saving || !changed) return;
    if (nameError) return nameRef.current?.focus();
    if (descriptionError) return;
    void save(
      'details',
      {
        ...(renamed && { name: newName }),
        ...(newDescription.trim() !== description.trim() && { description: newDescription }),
      },
      renamed ? `Renamed to ${newName}` : 'Changes saved'
    );
  };

  const deleteProject = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || typedName !== name) return;
    setSaving('danger');
    setError(null);
    const result = await apiRequest('DELETE', api, { confirm: typedName });
    if (result.ok) {
      toast({ title: `${owner}/${name} was deleted` });
      router.replace('/projects');
      router.refresh();
      return; // stay disabled while the next page loads
    }
    setError({ part: 'danger', message: result.error });
    setSaving(null);
  };

  return (
    <>
      <h1 className="sr-only">General settings</h1>
      <Section id="details" title="Details">
        <form onSubmit={saveDetails} noValidate className="max-w-xl space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="name">Project name</Label>
            <Input
              id="name"
              ref={nameRef}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              aria-invalid={!!nameError}
              aria-describedby="name-error name-help"
            />
            <ErrorMessage id="name-error">{nameError}</ErrorMessage>
            <p id="name-help" className="text-xs text-muted-foreground">
              {renamed
                ? `The project moves to a new address. Links to /${owner}/${name} will stop working.`
                : 'Letters, numbers, hyphens, underscores and periods.'}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="description">Description</Label>
            <Textarea
              id="description"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              rows={3}
              placeholder="A short description of this project"
              aria-invalid={!!descriptionError}
              aria-describedby="description-error"
            />
            <ErrorMessage id="description-error">{descriptionError}</ErrorMessage>
          </div>
          <ErrorMessage>{errorOf('details')}</ErrorMessage>
          <Button type="submit" disabled={!changed || saving !== null}>
            {saving === 'details' ? 'Saving...' : renamed ? 'Rename and save' : 'Save changes'}
          </Button>
        </form>
      </Section>

      <Section id="visibility" title="Visibility">
        <div className={boxStyles}>
          <ActionRow
            title={isPublic ? 'This project is public' : 'This project is private'}
            description={
              isPublic
                ? 'Anyone on the internet can see its files and history. Only members with write access can commit.'
                : 'Only its members can see it.'
            }
          >
            <Button
              variant="outline"
              disabled={saving !== null}
              onClick={() =>
                isPublic ? void save('visibility', { isPublic: false }, 'The project is now private') : setDialog('public')
              }
            >
              {isPublic ? 'Make private' : 'Make public'}
            </Button>
          </ActionRow>
        </div>
        <ErrorMessage>{errorOf('visibility')}</ErrorMessage>
      </Section>

      <Section id="danger" title="Danger zone" danger>
        <div className="divide-y divide-red-200 rounded-lg border border-red-300 dark:divide-red-900/60 dark:border-red-900">
          <ActionRow
            title={closed ? 'This project is closed' : 'Close this project'}
            description={
              closed
                ? 'It is read-only. Reopen it to let members commit and edit again.'
                : 'Makes it read-only for everyone: no commits and no live editing. You can reopen it at any time.'
            }
          >
            <Button
              variant="outline"
              disabled={saving !== null}
              onClick={() =>
                closed ? void save('danger', { closed: false }, 'The project is open again') : setDialog('close')
              }
            >
              {closed ? 'Reopen project' : 'Close project'}
            </Button>
          </ActionRow>
          <ActionRow
            title="Delete this project"
            description={
              isOwner
                ? 'Removes its files, history and members for good. This cannot be undone.'
                : `Only ${owner}, who owns this project, can delete it.`
            }
          >
            {isOwner && (
              <Button
                variant="destructive"
                disabled={saving !== null}
                onClick={() => {
                  setTypedName('');
                  setError(null);
                  setDialog('delete');
                }}
              >
                Delete project
              </Button>
            )}
          </ActionRow>
        </div>
        {dialog !== 'delete' && <ErrorMessage>{errorOf('danger')}</ErrorMessage>}
      </Section>

      <ConfirmDialog
        open={dialog === 'public'}
        onOpenChange={(open) => !open && setDialog(null)}
        onConfirm={() => void save('visibility', { isPublic: true }, 'The project is now public')}
        title="Make this project public?"
        description={`Anyone on the internet will be able to see all files of ${owner}/${name}, its whole history and the names of its members. Check that no commit contains passwords or keys.`}
        confirmText="Make public"
      />
      <ConfirmDialog
        open={dialog === 'close'}
        onOpenChange={(open) => !open && setDialog(null)}
        onConfirm={() => void save('danger', { closed: true }, 'The project is now closed')}
        title="Close this project?"
        description="Nobody will be able to commit or edit until an admin reopens it. Commit live edits that you want to keep first."
        confirmText="Close project"
      />
      <Dialog open={dialog === 'delete'} onOpenChange={(open) => !open && saving === null && setDialog(null)}>
        <DialogContent>
          <form onSubmit={deleteProject} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Delete this project?</DialogTitle>
              <DialogDescription>
                All files, history and members of {owner}/{name} will be deleted for good. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-name" className="leading-normal">
                Type <strong className="break-all">{name}</strong> to confirm
              </Label>
              <Input
                id="confirm-name"
                value={typedName}
                onChange={(e) => setTypedName(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
            <ErrorMessage>{errorOf('danger')}</ErrorMessage>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" disabled={saving !== null} onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={typedName !== name || saving !== null}>
                {saving === 'danger' ? 'Deleting...' : 'Delete project'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
