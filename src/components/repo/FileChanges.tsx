'use client';

import { FileX2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import type { CommitChange } from '@/server/commits';
import { FileDiff, type LineCounts, LineCount } from './FileDiff';
import type { RepoRef } from './paths';

interface FileChangesProps {
  repo: RepoRef;
  changes: CommitChange[];
  commitId: string;
  parentId: string | null;
}

export default function FileChanges({ repo, changes, commitId, parentId }: FileChangesProps) {
  // The stored counts are estimates; a diff that has been loaded knows better.
  const [counted, setCounted] = useState<Record<string, LineCounts>>({});
  const handleCounted = useCallback(
    (id: string, counts: LineCounts) => setCounted((all) => ({ ...all, [id]: counts })),
    []
  );

  if (!changes.length) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-14 text-center text-sm text-muted-foreground">
        <FileX2 className="h-8 w-8" aria-hidden />
        <p>This commit changed no files. It may have added or removed an empty folder.</p>
      </div>
    );
  }

  const countsOf = (change: CommitChange): LineCounts => counted[change.id] ?? change;
  const total = changes.reduce(
    (sum, change) => ({
      additions: sum.additions + countsOf(change).additions,
      deletions: sum.deletions + countsOf(change).deletions,
    }),
    { additions: 0, deletions: 0 }
  );

  return (
    <section aria-label="Changed files" className="space-y-4">
      <details className="group rounded-lg border bg-card text-sm" open={changes.length > 1 && changes.length <= 10}>
        <summary className="cursor-pointer select-none px-4 py-3">
          <span className="font-medium">
            {changes.length} {changes.length === 1 ? 'file' : 'files'} changed
          </span>
          <LineCount counts={total} className="ml-3" />
        </summary>
        <ul className="list-none max-h-72 overflow-y-auto border-t py-1">
          {changes.map((change, i) => (
            <li key={change.id}>
              <a href={`#file-${i + 1}`} className="flex items-center gap-3 px-4 py-1.5 hover:bg-muted/50">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{change.new_path ?? change.old_path}</span>
                <LineCount counts={countsOf(change)} className="text-xs" />
              </a>
            </li>
          ))}
        </ul>
      </details>

      {changes.map((change, i) => (
        <FileDiff
          key={change.id}
          id={`file-${i + 1}`}
          repo={repo}
          change={change}
          counts={countsOf(change)}
          commitId={commitId}
          parentId={parentId}
          onCounted={handleCounted}
        />
      ))}
    </section>
  );
}
