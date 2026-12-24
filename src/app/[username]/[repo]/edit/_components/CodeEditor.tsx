import type * as Monaco from 'monaco-editor';
import { useTheme } from 'next-themes';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { type CollabUser, type FileSession, type FileSessionView, type LockReason, MonacoBinding } from '@/lib/collab';
import { useCodeEditorStore } from '@/stores/useCodeEditorStore';
import type { MonacoState } from '../_lib/hooks';

const OPTIONS: Monaco.editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  padding: { top: 20, bottom: 16 }, // room for a name above the first line
  renderWhitespace: 'selection',
  fontFamily: '"Fira Code", "Cascadia Code", Consolas, monospace',
  lineHeight: 1.6,
  scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, alwaysConsumeMouseWheel: false },
};

const WHY_LOCKED: Record<LockReason, string> = {
  opening: 'The file is still being opened.',
  read: 'You can read this file, but not change it.',
  closed: 'This repository is closed.',
  too_large: 'Files over 1 MB can’t be edited here.',
  forbidden: 'You no longer have permission to edit this repository.',
  missing: 'This repository is not available any more.',
};

/** What a file gets back when it is opened again on the same page. */
export interface FileMemory {
  /** The commit message as typed so far. */
  message: string;
  /** Cursor and scroll position. */
  place: Monaco.editor.ICodeEditorViewState | null;
  /** Put the cursor into the text as soon as it is there. */
  takeFocus: boolean;
  /** While the text is shown. */
  editor: Monaco.editor.IStandaloneCodeEditor | null;
}

interface CodeEditorProps {
  monaco: MonacoState;
  session: FileSession | null;
  view: FileSessionView | null;
  projectId: string;
  path: string;
  /** Shown until the session is there. */
  fallbackText: string;
  fontSize: number;
  memory: FileMemory;
  nameOf: (user: CollabUser) => string;
}

/** The text of a file session: the live draft if there is one, else the committed version. */
export function CodeEditor({ monaco: { monaco, status }, session, view, projectId, path, fallbackText, fontSize, memory, nameOf }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const binding = useRef<MonacoBinding | null>(null);
  const { resolvedTheme } = useTheme();
  const darkTheme = useCodeEditorStore((state) => state.theme);
  const theme = useEditorTheme(monaco, resolvedTheme === 'light' ? 'vs' : darkTheme);

  const live = view?.live ?? null;
  const committed = view?.base.text ?? fallbackText;
  const lock = view ? view.lock : 'opening';
  const latest = useRef({ committed, nameOf });
  latest.current = { committed, nameOf };

  useEffect(() => {
    if (!monaco || !host.current) return;
    const created = monaco.editor.create(host.current, { ...OPTIONS, model: null });
    setEditor(created);
    return () => {
      setEditor(null);
      memory.place = created.saveViewState() ?? memory.place;
      created.dispose();
    };
  }, [monaco, memory]);

  // A model never outlives its binding: without it, Monaco's own undo would take over again.
  useEffect(() => {
    if (!monaco || !editor) return;
    // The language follows from the file name.
    const uri = monaco.Uri.from({ scheme: 'colab', authority: projectId, path: `/${path}` });
    monaco.editor.getModel(uri)?.dispose();
    const model = monaco.editor.createModel(live ? live.text.toString() : latest.current.committed, undefined, uri);
    editor.setModel(model);
    if (live) {
      binding.current = new MonacoBinding({
        monaco,
        text: live.text,
        model,
        editors: [editor],
        awareness: live.awareness,
        readOnly: !live.canWrite,
        nameOf: (user) => latest.current.nameOf(user),
      });
      session?.setEditor(binding.current);
    }
    // A new draft, or the draft after the committed text: stay where the user was.
    if (memory.place) editor.restoreViewState(memory.place);
    if (memory.takeFocus) editor.focus();
    memory.takeFocus = false;
    memory.editor = editor;
    return () => {
      memory.editor = null;
      // The next model may follow at once, but the focus goes with this one.
      memory.takeFocus = editor.hasTextFocus();
      // Null if the editor is already gone.
      memory.place = editor.saveViewState() ?? memory.place;
      session?.setEditor(null);
      binding.current?.destroy();
      binding.current = null;
      model.dispose();
    };
  }, [monaco, editor, live, session, projectId, path, memory]);

  useEffect(() => {
    const model = editor?.getModel();
    if (!live && model && model.getValue() !== committed) model.setValue(committed);
  }, [editor, live, committed]);

  useEffect(() => {
    editor?.updateOptions({
      fontSize,
      readOnly: lock !== null,
      domReadOnly: lock !== null, // no on-screen keyboard
      readOnlyMessage: lock ? { value: WHY_LOCKED[lock] } : undefined,
      ariaLabel: `Editor content, ${path}`,
    });
  }, [editor, fontSize, lock, path]);

  useEffect(() => binding.current?.refreshPeers(), [nameOf]);

  if (status === 'failed') {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div role="alert" className="flex flex-wrap items-center gap-3 border-b px-4 py-3 text-sm">
          <span className="flex-1">
            The code editor could not be loaded, so the file can only be read. Check your connection, or whether something
            blocks cdn.jsdelivr.net.
          </span>
          <Button size="sm" onClick={() => window.location.reload()}>
            Try again
          </Button>
        </div>
        <pre className="min-h-0 flex-1 overflow-auto p-4 text-sm">{live ? live.text.toString() : committed}</pre>
      </div>
    );
  }
  return (
    <div className="relative min-h-0 flex-1" data-lock={lock ?? ''} data-theme={theme}>
      {!editor && (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          Loading the editor…
        </p>
      )}
      {/* Monaco measures its container, so it must not depend on the content. */}
      <div ref={host} className="absolute inset-0" />
    </div>
  );
}

/** The theme is one setting for all editors on the page. */
function useEditorTheme(monaco: typeof Monaco | null, theme: string) {
  useEffect(() => monaco?.editor.setTheme(theme), [monaco, theme]);
  return theme;
}
