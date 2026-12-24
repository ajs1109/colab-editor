import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { CopyText } from './CopyText';

interface GoneFileProps {
  path: string;
  gone: { text: string; changed: boolean };
  repoHref: string;
}

export function GoneFile({ path, gone, repoHref }: GoneFileProps) {
  return (
    <section role="alert" className="flex min-h-0 flex-1 flex-col gap-4 p-4 sm:p-6">
      <div>
        <h2 className="text-lg font-semibold">This file was renamed or deleted</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {path} is no longer in the latest commit.{' '}
          {gone.changed
            ? 'Its uncommitted changes are only here: copy or download the text before you leave this page.'
            : 'This was its last text.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <CopyText text={gone.text} fileName={path.split('/').pop()!} />
        <Button asChild>
          <Link href={repoHref}>Go to the repository</Link>
        </Button>
      </div>
      <pre tabIndex={0} aria-label="Last text of the file" className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/40 p-4 text-sm">
        {gone.text}
      </pre>
    </section>
  );
}
