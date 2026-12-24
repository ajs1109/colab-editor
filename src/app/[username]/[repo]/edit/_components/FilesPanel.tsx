import { FilePlus2, FolderPlus, X } from 'lucide-react';
import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { FileListView } from '../_lib/file-list';
import type { Tree } from '../_lib/tree';
import { FileTree, type FileTreeHandle, type TreeAction } from './FileTree';

export interface FilesPanelProps {
  list: FileListView;
  tree: Tree;
  open: ReadonlySet<string>;
  onToggle: (folder: string, isOpen: boolean) => void;
  current: string;
  drafts: FileListView['drafts'];
  myId?: string;
  hrefFor: (path: string) => string;
  onOpenFile: (path: string) => void;
  onAction?: (action: TreeAction) => void;
  onRetry: () => void;
  treeHandle: React.MutableRefObject<FileTreeHandle | null>;
  roomy?: boolean;
  /** Shows a button for it. */
  onClose?: () => void;
}

/** The files of the repository, beside the editor or in a drawer. */
export function FilesPanel({ list, onRetry, treeHandle, onClose, ...props }: FilesPanelProps) {
  const own = useRef<FileTreeHandle | null>(null);
  const { onAction, roomy } = props;
  const buttonSize = roomy ? 'h-11 w-11' : 'h-8 w-8';
  const create = (type: 'file' | 'dir') => onAction?.({ kind: 'create', type, folder: own.current?.currentFolder() ?? '' });

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-0.5 border-b pl-3 pr-2">
        <h2 className="flex-1 text-sm font-medium">Files</h2>
        {onAction && (
          <>
            <Button variant="ghost" size="icon" className={buttonSize} aria-label="New file" title="New file" onClick={() => create('file')}>
              <FilePlus2 className="h-4 w-4" aria-hidden />
            </Button>
            <Button variant="ghost" size="icon" className={buttonSize} aria-label="New folder" title="New folder" onClick={() => create('dir')}>
              <FolderPlus className="h-4 w-4" aria-hidden />
            </Button>
          </>
        )}
        {onClose && (
          <Button variant="ghost" size="icon" className={buttonSize} aria-label="Close" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
      {list.entries ? (
        <FileTree
          handle={(handle) => {
            own.current = handle;
            if (handle) treeHandle.current = handle;
          }}
          {...props}
        />
      ) : list.failed ? (
        <div role="alert" className="space-y-3 p-4 text-sm text-muted-foreground">
          <p>The files could not be loaded.</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="space-y-3 p-3" aria-label="Loading files" role="img">
          {['w-2/3', 'w-1/2', 'w-3/4', 'w-1/3'].map((width) => (
            <Skeleton key={width} className={`h-4 ${width}`} />
          ))}
        </div>
      )}
    </>
  );
}
