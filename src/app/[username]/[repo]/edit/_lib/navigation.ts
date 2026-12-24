// Going from file to file without loading the page again. The address says which file is open.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoadedFile, RepoConnection } from './repo-connection';

export type FileState =
  | { status: 'loading' }
  | { status: 'open'; file: LoadedFile }
  /** No such file in the latest commit. `now` has it under its new name, if it was renamed. */
  | { status: 'missing'; now: string | null; deletedHere: boolean }
  | { status: 'failed'; message: string };

const LOADING: FileState = { status: 'loading' };

/**
 * Loads the file at `path`. The answer always belongs to `path`: one for a file that is no
 * longer wanted is ignored. `initial` is what the server sent along with the page.
 */
export function useFileAt(connection: RepoConnection | null, path: string, initial: LoadedFile) {
  const [result, setResult] = useState<{ path: string; state: FileState }>({
    path: initial.path,
    state: { status: 'open', file: initial },
  });
  const state = result.path === path ? result.state : LOADING;
  const isWanted = state.status === 'loading';

  useEffect(() => {
    if (!connection || !isWanted) return;
    let isCurrent = true;
    const load = async (): Promise<FileState> => {
      const file = await connection.loadFile(path);
      if (file) return { status: 'open', file };
      const now = await connection.findRenamed(path).catch(() => null);
      return { status: 'missing', now: now?.path ?? null, deletedHere: false };
    };
    load()
      .catch((error): FileState => ({ status: 'failed', message: error instanceof Error ? error.message : String(error) }))
      .then((next) => isCurrent && setResult({ path, state: next }));
    return () => {
      isCurrent = false;
    };
  }, [connection, path, isWanted]);

  return {
    state,
    retry: useCallback(() => setResult({ path, state: LOADING }), [path]),
    /** After the user has deleted the open file. */
    setDeleted: useCallback(
      () => setResult({ path, state: { status: 'missing', now: null, deletedHere: true } }),
      [path]
    ),
  };
}

interface Place {
  href: string;
  state: unknown;
  /** Position in the browser's history; null in browsers that don't tell. */
  index: number | null;
}

const currentPlace = (): Place => ({
  href: window.location.href,
  state: window.history.state,
  index: (window as { navigation?: { currentEntry?: { index: number } } }).navigation?.currentEntry?.index ?? null,
});

/** Marks links whose click handler asks by itself. */
export const ASKS_ITSELF = { 'data-asks-itself': '' };

/**
 * While there is a `question`, it is asked before links inside the app, Back and Forward take
 * the user away from the open file. The returned function asks it in all other cases.
 */
export function useLeaveGuard(question: string | null, pathname: string): () => boolean {
  const latest = useRef(question);
  latest.current = question;
  const mayLeave = useCallback(() => !latest.current || window.confirm(latest.current), []);

  const place = useRef<Place | null>(null);
  useEffect(() => {
    place.current = currentPlace();
  }, [pathname]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (link.getAttribute('target') === '_blank' || link.hasAttribute('download')) return;
      if (link.hasAttribute('data-asks-itself') || mayLeave()) return;
      event.preventDefault();
      event.stopPropagation();
    };

    // The browser has already gone back when it tells us. If the user stays, Next.js must not
    // hear of it (it listens on the window as well, but not while capturing), and the browser
    // has to return.
    let isReturning = false;
    const onPopState = (event: PopStateEvent) => {
      const from = place.current;
      place.current = currentPlace();
      if (isReturning) {
        isReturning = false;
        event.stopImmediatePropagation();
        return;
      }
      if (!from || mayLeave()) return;
      event.stopImmediatePropagation();
      const steps = from.index !== null && place.current.index !== null ? from.index - place.current.index : 0;
      if (steps) {
        isReturning = true;
        window.history.go(steps);
      } else {
        window.history.pushState(from.state, '', from.href);
        place.current = currentPlace();
      }
    };

    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState, true);
    };
  }, [mayLeave]);

  return mayLeave;
}
