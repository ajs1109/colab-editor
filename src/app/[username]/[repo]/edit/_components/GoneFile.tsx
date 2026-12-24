import Link from 'next/link';
import { editHref, repoHref } from '@/components/repo/paths';
import { Button } from '@/components/ui/button';
import type { EditRepo } from '../_lib/repo-connection';
import { CopyText } from './CopyText';

interface GoneFileProps {
  path: string;
  gone: { text: string; changed: boolean };
  repo: EditRepo;
  /** Set if it was renamed and the text here differs from the file under its new name. */
  newPath: string | null;
}

export function GoneFile({ path, gone, repo, newPath }: GoneFileProps) {
  const ref = { owner: repo.username, name: repo.name };
  return (
    <section role="alert" className="flex min-h-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold">This file was renamed or deleted</h2>
        <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {path} is no longer in the latest commit{newPath && `; it is now ${newPath}`}.{' '}
          {gone.changed
            ? 'Its uncommitted changes are only here: copy or download the text before you leave this file.'
            : 'This was its last text.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <CopyText text={gone.text} fileName={path.split('/').pop()!} />
        <Button asChild>
          {newPath ? (
            <Link href={editHref(ref, newPath)}>Open the renamed file</Link>
          ) : (
            <Link href={repoHref(ref)}>Go to the repository</Link>
          )}
        </Button>
      </div>
      <pre tabIndex={0} aria-label="Last text of the file" className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/40 p-4 text-sm">
        {gone.text}
      </pre>
    </section>
  );
}
