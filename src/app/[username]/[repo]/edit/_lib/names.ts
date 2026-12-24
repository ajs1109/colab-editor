import type { Person } from '@/lib/collab';

/** "you, ada and 2 others" */
export function listNames(people: Person[], myId?: string): string {
  const sorted = [...people].sort((a, b) => Number(b.id === myId) - Number(a.id === myId));
  const names = sorted.map(({ id, name }) => (id === myId ? 'you' : (name ?? 'someone')));
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}
