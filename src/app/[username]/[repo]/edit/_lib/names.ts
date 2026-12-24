import { cleanPath } from '@/components/repo/paths';
import type { Person } from '@/lib/collab';

/** "you, ada and 2 others" */
export function listNames(people: Person[], myId?: string): string {
  const sorted = [...people].sort((a, b) => Number(b.id === myId) - Number(a.id === myId));
  const names = sorted.map(({ id, name }) => (id === myId ? 'you' : (name ?? 'someone')));
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** The open file, from the address of the page: /<owner>/<repo>/edit/<path>. */
export function pathFromEditUrl(pathname: string): string {
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  return cleanPath(pathname.split('/').slice(4).map(decode).join('/'));
}

export const editTitle = (path: string, repo: { username: string; name: string }) =>
  `${path} · ${repo.username}/${repo.name}`;
