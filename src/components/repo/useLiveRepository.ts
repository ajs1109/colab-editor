'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/apiClient';
import type { File as RepoFile } from '@/types/project';
import { activityByPath, type Draft, loadDrafts, type Person, whoEdits } from './activity';
import type { Editing } from './room';
import { useRepositoryRoom } from './useRepositoryRoom';

/** How long after someone opens or leaves a file to look for new drafts: edits are stored in bursts. */
const DRAFTS_DELAY_MS = 3_000;
/** Drafts aren't announced, so while people are editing they are looked up now and then. */
const DRAFTS_INTERVAL_MS = 30_000;
const MAX_FAILURES = 3;

export interface NewCommit {
  id: string;
  seq: number;
  by: string | null;
}

/**
 * What happens in a repository while its page is open. Nothing here is needed for the page to
 * work, so failures are not reported.
 */
export function useLiveRepository({
  projectId,
  isLive,
  files,
  writers,
  drafts: initialDrafts,
}: {
  projectId: string;
  /** False for signed-out visitors, to save connections, and for old versions. They see the initial drafts. */
  isLive: boolean;
  files: RepoFile[];
  writers: Person[];
  /** As of when the page was made. */
  drafts: Draft[];
}) {
  const [claims, setClaims] = useState<Editing[]>([]);
  const [newest, setNewest] = useState<NewCommit | null>(null);
  // Belongs to the page it was loaded for; a refresh brings newer ones.
  const [loaded, setLoaded] = useState<{ drafts: Draft[]; after: Draft[] } | null>(null);
  const drafts = loaded?.after === initialDrafts ? loaded.drafts : initialDrafts;

  const latestInitial = useRef(initialDrafts);
  useEffect(() => {
    latestInitial.current = initialDrafts;
  });
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const failures = useRef(0);
  const updateDrafts = useCallback(
    (delay: number) => {
      if (timer.current || failures.current >= MAX_FAILURES) return;
      timer.current = setTimeout(() => {
        timer.current = undefined;
        const after = latestInitial.current;
        loadDrafts(supabase, projectId).then(
          (found) => {
            failures.current = 0;
            setLoaded({ drafts: found, after });
          },
          () => failures.current++
        );
      }, delay);
    },
    [projectId]
  );
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    []
  );

  const addCommit = (commit: NewCommit) =>
    setNewest((known) => (known && known.seq >= commit.seq ? known : commit));

  useRepositoryRoom(isLive ? projectId : null, {
    onEditing: (editing) => {
      setClaims(editing);
      updateDrafts(DRAFTS_DELAY_MS);
    },
    onCommit: ({ commitId, seq, committer }) => {
      addCommit({ id: commitId, seq, by: committer?.name ?? null });
      updateDrafts(0);
    },
    // The page may be older than the connection.
    onConnected: () => {
      failures.current = 0;
      updateDrafts(0);
      void supabase
        .from('commits')
        .select('id, seq, committer:committer_id (name)')
        .eq('project_id', projectId)
        .order('seq', { ascending: false })
        .limit(1)
        .then(({ data }) => {
          const commit = data?.[0];
          const by = commit?.committer as unknown as { name: string | null } | null;
          if (commit) addCommit({ id: commit.id, seq: commit.seq, by: by?.name ?? null });
        });
    },
  });

  const editing = useMemo(() => whoEdits(isLive ? claims : [], writers, files), [isLive, claims, writers, files]);
  const isAnyoneEditing = editing.length > 0;
  useEffect(() => {
    if (!isAnyoneEditing) return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') updateDrafts(0);
    }, DRAFTS_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [isAnyoneEditing, updateDrafts]);

  const activity = useMemo(() => activityByPath(editing, drafts), [editing, drafts]);
  return { editing, activity, newest };
}
