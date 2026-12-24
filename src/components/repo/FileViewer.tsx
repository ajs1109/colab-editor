'use client';

import { Copy, Download, Pencil, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/use-toast';
import { useFileContent } from '@/hooks/useFileContent';
import type { File as RepoFile } from '@/types/project';
import { CodeLine } from './CodeLine';
import { splitLines } from './diff';
import { useHighlighted } from './highlight';
import { editHref, formatSize, type RepoRef } from './paths';

/** Lines added to the page at a time: laying out a million takes many seconds. */
const LINE_STEP = 5_000;

interface FileViewerProps {
  file: RepoFile;
  repo: RepoRef;
  /** Commit the file list was read at; the latest one if there is none. */
  commitId?: string | null;
  /** Leave out to hide the edit controls. */
  onDelete?: () => void;
}

export function FileViewer({ file, repo, commitId, onDelete }: FileViewerProps) {
  const { toast } = useToast();
  const loaded = useFileContent({ username: repo.owner, repo: repo.name, path: file.path, commitId });
  const content = loaded.status === 'ready' ? loaded.content : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content ?? '');
      toast({ title: 'Copied', description: `${file.name} copied to clipboard` });
    } catch {
      toast({ variant: 'destructive', title: 'Could not copy', description: 'Your browser blocked the clipboard.' });
    }
  };

  const handleDownload = () => {
    const url = URL.createObjectURL(new Blob([content ?? ''], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section aria-label={file.name} className="min-w-0 overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center justify-between gap-2 border-b py-1.5 pl-4 pr-2">
        <h2 className="min-w-0 truncate text-sm">
          <span className="font-medium">{file.name}</span>
          {file.size != null && <span className="ml-2 text-xs text-muted-foreground">{formatSize(file.size)}</span>}
        </h2>
        <div className="flex shrink-0 items-center">
          <FileButton icon={Copy} label="Copy" onClick={handleCopy} disabled={content === null} />
          <FileButton icon={Download} label="Download" onClick={handleDownload} disabled={content === null} />
          {onDelete && (
            <>
              <Button variant="ghost" size="sm" asChild>
                <Link href={editHref(repo, file.path)}>
                  <Pencil className="h-4 w-4 sm:mr-1.5" aria-hidden />
                  <span className="sr-only sm:not-sr-only">Edit</span>
                </Link>
              </Button>
              <FileButton icon={Trash2} label="Delete" onClick={onDelete} className="text-red-600 dark:text-red-400" />
            </>
          )}
        </div>
      </div>

      {loaded.status === 'loading' && (
        <div className="space-y-3 p-6" role="status" aria-label="Loading file">
          {['w-1/2', 'w-3/4', 'w-2/3', 'w-1/3'].map((width) => (
            <Skeleton key={width} className={`h-4 ${width}`} />
          ))}
        </div>
      )}
      {loaded.status === 'error' && (
        <div className="flex flex-col items-center gap-3 p-8 text-sm" role="alert">
          <p className="text-muted-foreground">{loaded.message}</p>
          <Button variant="outline" size="sm" onClick={loaded.retry}>
            Try again
          </Button>
        </div>
      )}
      {content === '' && <p className="p-8 text-center text-sm text-muted-foreground">This file is empty.</p>}
      {!!content && <Code key={file.path} content={content} path={file.path} />}
    </section>
  );
}

function FileButton({
  icon: Icon,
  label,
  ...props
}: { icon: typeof Copy; label: string } & React.ComponentProps<typeof Button>) {
  return (
    <Button variant="ghost" size="sm" {...props}>
      <Icon className="h-4 w-4 sm:mr-1.5" aria-hidden />
      <span className="sr-only sm:not-sr-only">{label}</span>
    </Button>
  );
}

const Code = memo(function Code({ content, path }: { content: string; path: string }) {
  const highlighted = useHighlighted(content, path);
  const [limit, setLimit] = useState(LINE_STEP);
  const all = useMemo(() => splitLines(content).lines, [content]);
  const lines = useMemo(() => all.slice(0, limit), [all, limit]);

  return (
    <>
      <div className="flex font-mono text-xs leading-5">
        <pre aria-hidden className="shrink-0 select-none border-r py-3 pl-3 pr-3 text-right text-muted-foreground">
          {lines.map((_, i) => i + 1).join('\n')}
        </pre>
        <pre tabIndex={0} aria-label="File contents" className="min-w-0 flex-1 overflow-x-auto px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <code>
            {highlighted
              ? lines.map((line, i) => (
                  <span key={i}>
                    <CodeLine text={line} tokens={highlighted[i]} />
                    {'\n'}
                  </span>
                ))
              : lines.join('\n')}
          </code>
        </pre>
      </div>
      {limit < all.length && (
        <div className="flex flex-wrap items-center justify-center gap-3 border-t p-3 text-sm text-muted-foreground">
          {limit.toLocaleString('en-US')} of {all.length.toLocaleString('en-US')} lines
          <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + LINE_STEP)}>
            Show more
          </Button>
        </div>
      )}
    </>
  );
});
