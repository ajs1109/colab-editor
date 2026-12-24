'use client';

// The diff of one file in a commit. Its text is only loaded once it is open and close to
// the visible part of the page, so a commit with hundreds of files stays light.
import { ChevronDown, UnfoldVertical } from 'lucide-react';
import Link from 'next/link';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { CommitChange } from '@/server/commits';
import { CodeLine } from './CodeLine';
import { countChanges, type DiffRow, type DiffSection, type DiffText, diffTexts, splitLines, toRows, toSections } from './diff';
import { useHighlighted } from './highlight';
import { pathHref, type RepoRef } from './paths';

export interface LineCounts {
  additions: number;
  deletions: number;
}

// Larger diffs start out collapsed.
const LARGE_CHANGE = 500;
const LARGE_FILE = 200_000;
/** Rows added to the page at a time. */
const ROW_STEP = 1_000;
const MAX_LINE_LENGTH = 1_000;

const TYPES = {
  added: { label: 'Added', style: 'border-green-600/30 bg-green-500/10 text-green-800 dark:text-green-300' },
  modified: { label: 'Modified', style: 'text-muted-foreground' },
  deleted: { label: 'Deleted', style: 'border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-300' },
  renamed: { label: 'Renamed', style: 'border-blue-600/30 bg-blue-500/10 text-blue-800 dark:text-blue-300' },
};

interface FileDiffProps {
  id: string;
  repo: RepoRef;
  change: CommitChange;
  counts: LineCounts;
  commitId: string;
  parentId: string | null;
  onCounted: (changeId: string, counts: LineCounts) => void;
}

export const FileDiff = memo(function FileDiff({ id, repo, change, counts, commitId, parentId, onCounted }: FileDiffProps) {
  const isLarge = change.additions + change.deletions > LARGE_CHANGE || change.size > LARGE_FILE;
  // Null until the visitor decides.
  const [isToggled, setToggled] = useState<boolean | null>(null);
  const [wasNear, setWasNear] = useState(false);
  const card = useRef<HTMLElement>(null);
  const isOpen = isToggled ?? (!isLarge || change.same_content);
  const path = change.new_path ?? change.old_path ?? '';
  const type = TYPES[change.change_type];

  useEffect(() => {
    if (wasNear) return;
    let timer: ReturnType<typeof setTimeout>;
    const observer = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(timer);
        // The delay skips files that are only scrolled past.
        if (entry.isIntersecting) timer = setTimeout(() => setWasNear(true), 150);
      },
      { rootMargin: '400px' }
    );
    observer.observe(card.current!);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [wasNear]);

  return (
    <article ref={card} id={id} aria-label={path} className="scroll-mt-20 rounded-lg border bg-card">
      <div
        className={cn(
          'sticky top-16 z-10 flex items-center gap-2 rounded-t-lg bg-muted py-1.5 pl-1.5 pr-3 text-sm',
          isOpen ? 'border-b' : 'rounded-b-lg'
        )}
      >
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0"
          aria-expanded={isOpen}
          onClick={() => setToggled(!isOpen)}
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform', !isOpen && '-rotate-90')} aria-hidden />
          <span className="sr-only">Changes to {path}</span>
        </Button>
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {change.change_type === 'renamed' && change.old_path && (
            <span className="text-muted-foreground">{change.old_path} → </span>
          )}
          {change.new_path ? (
            <Link href={pathHref(repo, change.new_path, commitId)} className="font-medium hover:underline">
              {change.new_path}
            </Link>
          ) : (
            <span className="font-medium">{path}</span>
          )}
        </div>
        <span className={cn('hidden shrink-0 rounded-full border px-2 py-0.5 text-xs sm:inline', type.style)}>
          {type.label}
        </span>
        <LineCount counts={counts} className="shrink-0 text-xs" />
      </div>

      {isOpen &&
        (change.same_content ? (
          <Message>
            {change.change_type === 'renamed' ? 'The file was renamed without other changes.' : 'No changes to the text.'}
          </Message>
        ) : wasNear ? (
          <DiffBody repo={repo} change={change} commitId={commitId} parentId={parentId} onCounted={onCounted} />
        ) : (
          <Loading />
        ))}
      {!isOpen && isLarge && isToggled === null && (
        <div className="flex flex-wrap items-center justify-center gap-3 border-t p-5 text-sm text-muted-foreground">
          Large changes are not shown at first.
          <Button variant="outline" size="sm" onClick={() => setToggled(true)}>
            Show changes
          </Button>
        </div>
      )}
    </article>
  );
});

export function LineCount({ counts, className }: { counts: LineCounts; className?: string }) {
  if (!counts.additions && !counts.deletions) return null;
  return (
    <span className={cn('whitespace-nowrap font-mono tabular-nums', className)}>
      <span className="text-green-700 dark:text-green-400">+{counts.additions.toLocaleString('en-US')}</span>{' '}
      <span className="text-red-700 dark:text-red-400">−{counts.deletions.toLocaleString('en-US')}</span>
    </span>
  );
}

const Message = ({ children }: { children: React.ReactNode }) => (
  <p className="p-6 text-center text-sm text-muted-foreground">{children}</p>
);

const Loading = () => (
  <div className="space-y-3 p-6" role="status" aria-label="Loading changes">
    {['w-1/2', 'w-3/4', 'w-2/3'].map((width) => (
      <Skeleton key={width} className={`h-3.5 ${width}`} />
    ))}
  </div>
);

interface LoadedDiff {
  oldText: string;
  newText: string;
  old: DiffText;
  new: DiffText;
  sections: DiffSection[];
  counts: LineCounts;
}

async function loadDiff(
  repo: RepoRef,
  change: CommitChange,
  commitId: string,
  parentId: string | null,
  signal: AbortSignal
): Promise<LoadedDiff> {
  const load = async (path: string, commit: string): Promise<string> => {
    const query = new URLSearchParams({ path, commit });
    const response = await fetch(
      `/api/repo/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/files?${query}`,
      // What a file was at a commit never changes, but who may read it does.
      { signal, cache: 'no-store' }
    );
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    return body.file.content;
  };
  const hasOld = change.change_type !== 'added' && change.old_path && parentId;
  const hasNew = change.change_type !== 'deleted' && change.new_path;
  const [oldText, newText] = await Promise.all([
    hasOld ? load(change.old_path!, parentId!) : '',
    hasNew ? load(change.new_path!, commitId) : '',
  ]);
  const before = splitLines(oldText);
  const after = splitLines(newText);
  const runs = diffTexts(before, after);
  return { oldText, newText, old: before, new: after, sections: toSections(runs), counts: countChanges(runs) };
}

function DiffBody({
  repo,
  change,
  commitId,
  parentId,
  onCounted,
}: Pick<FileDiffProps, 'repo' | 'change' | 'commitId' | 'parentId' | 'onCounted'>) {
  const [attempt, setAttempt] = useState(0);
  const [diff, setDiff] = useState<LoadedDiff | 'failed' | null>(null);
  const { owner, name } = repo;

  useEffect(() => {
    const controller = new AbortController();
    setDiff(null);
    loadDiff({ owner, name }, change, commitId, parentId, controller.signal).then(
      (loaded) => {
        if (controller.signal.aborted) return;
        setDiff(loaded);
        onCounted(change.id, loaded.counts);
      },
      () => !controller.signal.aborted && setDiff('failed')
    );
    return () => controller.abort();
  }, [attempt, owner, name, change, commitId, parentId, onCounted]);

  if (!diff) return <Loading />;
  if (diff === 'failed') {
    return (
      <div className="flex flex-col items-center gap-3 p-6 text-sm text-muted-foreground" role="alert">
        Could not load these changes.
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </div>
    );
  }
  if (!diff.sections.length) return <Message>The file is empty.</Message>;
  return <DiffTable diff={diff} oldPath={change.old_path ?? ''} newPath={change.new_path ?? ''} />;
}

function DiffTable({ diff, oldPath, newPath }: { diff: LoadedDiff; oldPath: string; newPath: string }) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const [limit, setLimit] = useState(ROW_STEP);
  const oldTokens = useHighlighted(diff.oldText, oldPath);
  const newTokens = useHighlighted(diff.newText, newPath);

  const { blocks, isCut } = useMemo(() => {
    const blocks: ({ gap: number; count: number } | { rows: DiffRow[] })[] = [];
    let left = limit;
    for (let i = 0; i < diff.sections.length; i++) {
      if (left <= 0) return { blocks, isCut: true };
      const section = diff.sections[i];
      if (section.kind === 'gap' && !opened.has(i)) {
        blocks.push({ gap: i, count: section.run.count });
        continue;
      }
      const runs = section.kind === 'gap' ? [section.run] : section.runs;
      const rows = toRows(runs, left);
      blocks.push({ rows });
      left -= rows.length;
      if (rows.length < runs.reduce((sum, run) => sum + run.count, 0)) return { blocks, isCut: true };
    }
    return { blocks, isCut: false };
  }, [diff, opened, limit]);

  const digits = String(Math.max(diff.old.lines.length, diff.new.lines.length)).length;

  return (
    <div className="overflow-hidden rounded-b-lg">
      <table className="w-full table-fixed border-collapse font-mono text-[11px] leading-5 sm:text-xs sm:leading-5">
        <caption className="sr-only">Changes to {newPath || oldPath}</caption>
        <colgroup>
          <col style={{ width: `${digits + 2}ch` }} />
          <col style={{ width: `${digits + 2}ch` }} />
          <col className="w-5" />
          <col />
        </colgroup>
        <thead className="sr-only">
          <tr>
            <th scope="col">Old line</th>
            <th scope="col">New line</th>
            <th scope="col">Change</th>
            <th scope="col">Text</th>
          </tr>
        </thead>
        <tbody>
          {blocks.map((block) =>
            'rows' in block ? (
              block.rows.map((row) => {
                const isOld = row.type === 'del';
                const line = (isOld ? row.oldLine : row.newLine)!;
                const text = isOld ? diff.old : diff.new;
                const isLastWithoutNewline =
                  row.type !== 'same' && line === text.lines.length - 1 && !text.endsWithNewline;
                return (
                  <tr
                    key={`${row.oldLine}:${row.newLine}`}
                    className={cn(
                      row.type === 'add' && 'bg-green-500/15',
                      row.type === 'del' && 'bg-red-500/15'
                    )}
                  >
                    <LineNumber line={row.oldLine} type={row.type} />
                    <LineNumber line={row.newLine} type={row.type} />
                    <td className="select-none text-center align-top text-muted-foreground">
                      {row.type === 'add' ? '+' : row.type === 'del' ? '−' : ''}
                    </td>
                    <td className="whitespace-pre-wrap pr-3 align-top [overflow-wrap:anywhere] [tab-size:4]">
                      <CodeLine
                        text={text.lines[line]}
                        tokens={(isOld ? oldTokens : newTokens)?.[line]}
                        maxLength={MAX_LINE_LENGTH}
                      />
                      {isLastWithoutNewline && (
                        <span className="ml-2 select-none font-sans text-muted-foreground">(no newline at end of file)</span>
                      )}
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr key={`gap-${block.gap}`} className="bg-blue-500/10">
                <td colSpan={4}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-1.5 font-sans text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => setOpened((all) => new Set(all).add(block.gap))}
                  >
                    <UnfoldVertical className="h-3.5 w-3.5" aria-hidden />
                    Show {block.count.toLocaleString('en-US')} unchanged lines
                  </button>
                </td>
              </tr>
            )
          )}
        </tbody>
      </table>
      {isCut && (
        <div className="border-t p-3 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + ROW_STEP)}>
            Show more lines
          </Button>
        </div>
      )}
    </div>
  );
}

const LineNumber = ({ line, type }: { line: number | null; type: DiffRow['type'] }) => (
  <td
    className={cn(
      'select-none px-1 text-right align-top text-muted-foreground',
      type === 'add' && 'bg-green-500/10',
      type === 'del' && 'bg-red-500/10'
    )}
  >
    {line === null ? '' : line + 1}
  </td>
);
