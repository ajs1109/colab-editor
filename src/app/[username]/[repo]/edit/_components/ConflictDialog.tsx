import type * as Monaco from 'monaco-editor';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { CollabProvider, DraftConflict } from '@/lib/collab';
import { CopyText } from './CopyText';

interface ConflictDialogProps {
  open: boolean;
  /** Closing it decides nothing. */
  onOpenChange: (open: boolean) => void;
  monaco: typeof Monaco | null;
  path: string;
  /** The file as it is now, which others may be editing. */
  live: CollabProvider;
  conflict: DraftConflict;
  onKeepMine: () => void;
  onDropMine: () => void;
}

/** A commit from elsewhere replaced the file; the user decides about their own version. */
export function ConflictDialog({ open, onOpenChange, monaco, path, live, conflict, onKeepMine, onDropMine }: ConflictDialogProps) {
  const [theirs, setTheirs] = useState('');
  useEffect(() => {
    if (!open) return;
    const update = () => setTheirs(live.text.toString());
    update();
    live.text.observe(update);
    return () => live.text.unobserve(update);
  }, [open, live]);

  const wasCommitting = conflict.cause === 'commit';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[95dvh] max-w-5xl flex-col">
        <DialogHeader>
          <DialogTitle>Someone else changed this file</DialogTitle>
          <DialogDescription>
            {wasCommitting ? 'Nothing has been committed. ' : ''}A newer version of {path} was committed from outside this
            editor. Below, what the latest version has is marked in red and what your version has in green.
          </DialogDescription>
        </DialogHeader>
        <Diff monaco={monaco} path={path} original={theirs} modified={conflict.yours} />
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          <CopyText text={conflict.yours} fileName={path.split('/').pop()!} />
          <span className="hidden flex-1 sm:block" />
          <Button variant="outline" onClick={onDropMine}>
            Discard mine, keep the latest
          </Button>
          <Button onClick={onKeepMine}>{wasCommitting ? 'Commit mine on top' : 'Put my version back'}</Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {wasCommitting
            ? 'Committing yours replaces the marked changes in the file. Both versions stay in the history.'
            : 'Putting yours back changes the text for everyone in the file. It isn’t committed until someone does so.'}
        </p>
      </DialogContent>
    </Dialog>
  );
}

function Diff({ monaco, path, original, modified }: { monaco: typeof Monaco | null; path: string; original: string; modified: string }) {
  // State rather than a ref: the dialog renders its content later than this component.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [models, setModels] = useState<Monaco.editor.IDiffEditorModel | null>(null);

  useEffect(() => {
    if (!monaco || !host) return;
    const uri = (side: string) => monaco.Uri.from({ scheme: 'colab-diff', authority: side, path: `/${path}` });
    const next = {
      original: monaco.editor.createModel('', undefined, uri('latest')),
      modified: monaco.editor.createModel('', undefined, uri('yours')),
    };
    const editor = monaco.editor.createDiffEditor(host, {
      readOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      hideUnchangedRegions: { enabled: true },
      originalAriaLabel: 'Latest version',
      modifiedAriaLabel: 'Your version',
    });
    // The tooltips of all editors on the page belong to the one created last. With a diff editor
    // they stop working when it is disposed, and then suggestions in the other editors fail too.
    // A normal editor hands them to something that stays, even if it is disposed itself.
    monaco.editor.create(document.createElement('div'), { model: null }).dispose();
    editor.setModel(next);
    setModels(next);
    return () => {
      setModels(null);
      editor.dispose();
      next.original.dispose();
      next.modified.dispose();
    };
  }, [monaco, host, path]);

  useEffect(() => models?.original.setValue(original), [models, original]);
  useEffect(() => models?.modified.setValue(modified), [models, modified]);

  return <div ref={setHost} className="h-[50dvh] overflow-hidden rounded-md border" />;
}
