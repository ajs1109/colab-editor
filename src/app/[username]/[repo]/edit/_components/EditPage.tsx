'use client';

import { type EditRepo, type LoadedFile } from '../_lib/repo-connection';
import { useMonaco, useRepoConnection } from '../_lib/hooks';
import { FileEditor } from './FileEditor';

/**
 * The editor for one repository. Everything about a single file is in FileEditor, which is
 * mounted per path: to switch files without loading the page again, render it with another
 * `file` (see RepoConnection.loadFile). Leaving a file stores its last edits, and opening it
 * again waits for that.
 */
export default function EditPage({ repo, file }: { repo: EditRepo; file: LoadedFile }) {
  const connection = useRepoConnection(repo);
  const monaco = useMonaco();

  return (
    // The header of the app takes 4rem.
    <main className="flex h-[calc(100dvh-4rem)] min-h-[26rem] flex-col">
      <FileEditor key={file.path} repo={repo} connection={connection} monaco={monaco} file={file} />
    </main>
  );
}
