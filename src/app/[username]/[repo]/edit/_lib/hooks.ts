import { loader } from '@monaco-editor/react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type * as Monaco from 'monaco-editor';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { defineMonacoThemes } from '@/constants/editor-theme';
import { supabase } from '@/lib/apiClient';
import type { FileSession, FileSessionView, Person } from '@/lib/collab';
import { type EditRepo, type LoadedFile, RepoConnection } from './repo-connection';

/** The connection for a repository page. Null until the page runs in the browser. */
export function useRepoConnection(repo: EditRepo): RepoConnection | null {
  const [connection, setConnection] = useState<RepoConnection | null>(null);
  // The server makes a new object for every render of the page.
  const key = JSON.stringify(repo);
  useEffect(() => {
    const next = new RepoConnection(JSON.parse(key));
    setConnection(next);
    return () => {
      setConnection(null);
      next.close();
    };
  }, [key]);
  return connection;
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

/** Asks before leaving the page, by any way, while something would be lost. */
export function useLeaveWarning(unsafe: boolean) {
  useEffect(() => {
    if (!unsafe) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [unsafe]);
}

/** The same for links inside the app, which don't unload the page. */
export function useLinkWarning(unsafe: boolean) {
  useEffect(() => {
    if (!unsafe) return;
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (link.getAttribute('target') === '_blank' || link.hasAttribute('download')) return;
      if (window.confirm('Some of your edits aren’t saved and would be lost. Leave this file anyway?')) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [unsafe]);
}
