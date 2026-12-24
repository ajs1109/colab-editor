import { sendJson } from './api';

/** Path of a repository page. `owner` is the owner's username, not the visitor's. */
export function repoPath(owner: string, name: string): string {
  return `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** Changes made through the repository API. They throw ApiError. */
export const projects = {
  setClosed: (owner: string, name: string, closed: boolean) =>
    sendJson<{ url: string }>('PATCH', `/api/repo${repoPath(owner, name)}`, { closed }),
  delete: (owner: string, name: string) =>
    sendJson<{ ok: true }>('DELETE', `/api/repo${repoPath(owner, name)}`, { confirm: name }),
};
