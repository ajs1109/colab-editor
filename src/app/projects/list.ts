// Searching, filtering and sorting of project lists, and who may do what.
import type { MyProject, ProjectSummary } from '@/server/projects';

export type StateFilter = 'open' | 'closed' | 'all';
export type SortOrder = 'active' | 'newest' | 'name';

const byName = (a: ProjectSummary, b: ProjectSummary) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true });

const COMPARE: Record<SortOrder, (a: ProjectSummary, b: ProjectSummary) => number> = {
  active: (a, b) => Date.parse(b.active_at) - Date.parse(a.active_at) || byName(a, b),
  newest: (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || byName(a, b),
  name: byName,
};

/** Every word has to occur in the name, the description or the owner's name. */
export function searchProjects<T extends ProjectSummary>(projects: T[], term: string): T[] {
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  return projects.filter((project) => {
    const text = `${project.owner.name ?? ''}/${project.name} ${project.description ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function filterByState<T extends ProjectSummary>(projects: T[], state: StateFilter): T[] {
  return state === 'all' ? projects : projects.filter(({ closed }) => closed === (state === 'closed'));
}

export function sortProjects<T extends ProjectSummary>(projects: T[], order: SortOrder): T[] {
  return [...projects].sort(COMPARE[order]);
}

/** What to offer. The API and the database decide what is really allowed. */
export function projectActions({ role }: Pick<MyProject, 'role'>) {
  const manage = role === 'owner' || role === 'admin';
  return { settings: manage, close: manage, delete: role === 'owner' };
}

const DATE = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

/** Fixed locale and time zone, so that the server and the browser render the same text. */
export function formatDate(value: string | Date): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : DATE.format(date);
}
