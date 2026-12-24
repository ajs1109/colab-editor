import { useEffect, useState } from 'react';

type FileContent =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; content: string };

interface UseFileContentProps {
  username: string;
  repo: string;
  path: string;
  /** Commit whose version to load; the latest one if left out. */
  commitId?: string | null;
}

/** Loads the text of one file, again whenever the file or the commit changes. */
export function useFileContent({ username, repo, path, commitId }: UseFileContentProps) {
  const [attempt, setAttempt] = useState(0);
  const query = new URLSearchParams({ path, ...(commitId ? { commit: commitId } : {}) });
  const url = `/api/repo/${encodeURIComponent(username)}/${encodeURIComponent(repo)}/files?${query}`;
  const key = `${attempt} ${url}`;
  // Remembers which request it answers, so another file's text is never shown.
  const [result, setResult] = useState<{ key: string; value: FileContent } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const finish = (value: FileContent) => {
      if (!controller.signal.aborted) setResult({ key, value });
    };

    const load = async (): Promise<FileContent> => {
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      const body = await response.json();
      return response.ok
        ? { status: 'ready', content: body.file.content }
        : { status: 'error', message: body.error };
    };
    // Rejects when offline or when the answer isn't JSON.
    load().then(finish, () => finish({ status: 'error', message: 'Could not load this file' }));

    return () => controller.abort();
  }, [key, url]);

  const value: FileContent = result?.key === key ? result.value : { status: 'loading' };
  return { ...value, retry: () => setAttempt((n) => n + 1) };
}
