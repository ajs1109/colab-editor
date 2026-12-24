// URLs of repository pages, and lookups in a repository's flat list of files.
import type { File as RepoFile } from '@/types/project';
import { repoPath } from '@/utils/projects';

/** A repository as it appears in URLs: `owner` is the owner's username. */
export interface RepoRef {
  owner: string;
  name: string;
}

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

export const repoHref = ({ owner, name }: RepoRef) => repoPath(owner, name);

/** A file or folder: at the latest version, or as of `commitId`. '' is the root. */
export function pathHref(repo: RepoRef, path: string, commitId?: string | null): string {
  if (commitId) return `${repoHref(repo)}/tree/${commitId}${path && `/${encodePath(path)}`}`;
  return `${repoHref(repo)}${path && `?path=${encodePath(path)}`}`;
}

export const editHref = (repo: RepoRef, path: string) => `${repoHref(repo)}/edit/${encodePath(path)}`;
export const commitHref = (repo: RepoRef, commitId: string) => `${repoHref(repo)}/commit/${commitId}`;

export function commitsHref(repo: RepoRef, { page = 1, committer }: { page?: number; committer?: string } = {}) {
  const query = new URLSearchParams();
  if (committer) query.set('committer', committer);
  if (page > 1) query.set('page', String(page));
  return `${repoHref(repo)}/commits${query.size ? `?${query}` : ''}`;
}

export const shortId = (commitId: string) => commitId.slice(0, 7);

/** The path a /tree/<commit>/… URL points at. */
export function pathFromTreeUrl(pathname: string): string {
  return cleanPath(
    pathname
      .split('/')
      .slice(5)
      .map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      })
      .join('/')
  );
}

export const cleanPath = (path: string) => path.split('/').filter(Boolean).join('/');
export const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');

export type Location =
  | { kind: 'folder'; path: string }
  | { kind: 'file'; path: string; file: RepoFile }
  | { kind: 'missing'; path: string };

/** What is at `path` in `files`. */
export function locate(files: RepoFile[], path: string): Location {
  if (!path) return { kind: 'folder', path };
  const entry = files.find((file) => file.path === path);
  if (entry?.type === 'file') return { kind: 'file', path, file: entry };
  if (entry || files.some((file) => file.path.startsWith(`${path}/`))) return { kind: 'folder', path };
  return { kind: 'missing', path };
}

/** The direct children of `folder`, in the order of `files`. */
export const childrenOf = (files: RepoFile[], folder: string) =>
  files.filter((file) => parentOf(file.path) === folder);

/** Files and folders whose path contains `query`; matches in the name itself come first. */
export function searchFiles(files: RepoFile[], query: string): RepoFile[] {
  const wanted = query.trim().toLowerCase();
  const inName: RepoFile[] = [];
  const inPath: RepoFile[] = [];
  for (const file of files) {
    if (file.name.toLowerCase().includes(wanted)) inName.push(file);
    else if (file.path.toLowerCase().includes(wanted)) inPath.push(file);
  }
  return [...inName, ...inPath];
}

export function findReadme(files: RepoFile[]): RepoFile | undefined {
  const readmes = files.filter((file) => file.type === 'file' && file.path.toLowerCase() === 'readme.md');
  return readmes.find((file) => file.path === 'README.md') ?? readmes[0];
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(kb < 10 ? 1 : 0)} KB` : `${(kb / 1024).toFixed(1)} MB`;
}
