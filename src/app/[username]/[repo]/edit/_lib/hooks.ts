import { loader } from '@monaco-editor/react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type * as Monaco from 'monaco-editor';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { defineMonacoThemes } from '@/constants/editor-theme';
import { supabase } from '@/lib/apiClient';
import type { FileSession, FileSessionView, Person } from '@/lib/collab';
import { EMPTY_LIST, type FileListView } from './file-list';
import { type EditRepo, type LoadedFile, RepoConnection } from './repo-connection';

/**
 * The connection for a repository page. Null until the page runs in the browser. `commitId` is
 * the latest commit that the page knows of; it is only read at the start.
 */
export function useRepoConnection(repo: EditRepo, commitId: string): RepoConnection | null {
  const [connection, setConnection] = useState<RepoConnection | null>(null);
  const start = useRef(commitId);
  // The server makes a new object for every render of the page.
  const key = JSON.stringify(repo);
  useEffect(() => {
    const next = new RepoConnection(JSON.parse(key), start.current);
    setConnection(next);
    return () => {
      setConnection(null);
      next.close();
    };
  }, [key]);
  return connection;
}

/** The files of the latest commit. */
export function useFileList(connection: RepoConnection | null): FileListView {
  const files = connection?.files;
  const subscribe = useCallback((callback: () => void) => files?.subscribe(callback) ?? (() => {}), [files]);
  return useSyncExternalStore(subscribe, () => files?.getView() ?? EMPTY_LIST, () => EMPTY_LIST);
}

export interface OpenFile {
  session: FileSession;
  view: FileSessionView;
}

/** Keeps a file open while mounted. `file` is only read when its path changes. */
export function useFileSession(connection: RepoConnection | null, file: LoadedFile): OpenFile | null {
  const [session, setSession] = useState<FileSession | null>(null);
  useEffect(() => {
    if (!connection) return;
    const next = connection.openFile(file);
    setSession(next);
    return () => {
      setSession(null);
      void connection.closeFile(next);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- an open file follows its commits by itself
  }, [connection, file.path]);

  const subscribe = useCallback((callback: () => void) => session?.subscribe(callback) ?? (() => {}), [session]);
  const view = useSyncExternalStore(subscribe, () => session?.getView() ?? null, () => null);
  return session && view && { session, view };
}

/** Names and pictures from the database: what other clients say about themselves isn't reliable. */
export function usePeople(ids: string[]): Map<string, Person> {
  const wanted = Array.from(new Set(ids)).sort();
  const { data } = useQuery({
    queryKey: ['people', wanted],
    enabled: wanted.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await supabase.from('users').select('id, name, avatar').in('id', wanted);
      if (error) throw error;
      return data as Person[];
    },
  });
  return useMemo(() => new Map((data ?? []).map((person) => [person.id, person])), [data]);
}

export type MonacoState = { status: 'loading' | 'failed'; monaco: null } | { status: 'ready'; monaco: typeof Monaco };

const MONACO_PATIENCE = 20_000;

/** The editor comes from a CDN, which can be blocked or slow. */
export function useMonaco(): MonacoState {
  const [state, setState] = useState<MonacoState>({ status: 'loading', monaco: null });
  useEffect(() => {
    let isCurrent = true;
    const update = (next: MonacoState) => {
      if (isCurrent) setState(next);
    };
    const timer = setTimeout(() => update({ status: 'failed', monaco: null }), MONACO_PATIENCE);
    loader
      .init()
      .then(
        (monaco) => {
          defineMonacoThemes(monaco);
          // Other files of the repository aren't loaded, so every import would be "not found".
          const { typescriptDefaults, javascriptDefaults } = monaco.languages.typescript;
          [typescriptDefaults, javascriptDefaults].forEach((defaults) =>
            defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true })
          );
          update({ status: 'ready', monaco });
        },
        () => update({ status: 'failed', monaco: null })
      )
      .finally(() => clearTimeout(timer));
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, []);
  return state;
}

/** Asks before closing or reloading the page while something would be lost. */
export function useLeaveWarning(unsafe: boolean) {
  useEffect(() => {
    if (!unsafe) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [unsafe]);
}
