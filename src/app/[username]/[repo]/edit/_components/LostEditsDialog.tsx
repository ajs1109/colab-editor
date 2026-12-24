import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ToastAction } from '@/components/ui/toast';
import { toast } from '@/components/ui/use-toast';
import type { LostEdits } from '../_lib/repo-connection';
import { CopyText, downloadText } from './CopyText';

/** The same on another page. Stays until it is closed. */
export function announceLostEdits({ path, text }: LostEdits) {
  toast({
    variant: 'destructive',
    title: 'Your last edits were not saved',
    description: `The latest edits in ${path} could not be stored when you left it.`,
    duration: Infinity,
    action: (
      <ToastAction altText="Download the text" onClick={() => downloadText(text, path.split('/').pop()!)}>
        Download
      </ToastAction>
    ),
  });
}

/** The connection broke at the very moment when a file was left. */
export function LostEditsDialog({ lost, onClose }: { lost: LostEdits | null; onClose: () => void }) {
  return (
    <Dialog open={!!lost} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90dvh] max-w-[calc(100vw-2rem)] flex-col rounded-lg sm:max-w-2xl">
        {lost && (
          <>
            <DialogHeader>
              <DialogTitle>Your last edits were not saved</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                The latest edits in {lost.path} could not be stored when you left it. This is the whole text as you had it.
              </DialogDescription>
            </DialogHeader>
            <pre tabIndex={0} aria-label="Unsaved text" className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/40 p-3 text-sm">
              {lost.text}
            </pre>
            <div className="flex flex-wrap gap-2">
              <CopyText text={lost.text} fileName={lost.path.split('/').pop()!} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
