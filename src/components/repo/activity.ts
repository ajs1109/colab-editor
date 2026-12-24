// What is going on in a repository besides its commits: who is editing which file right now
// (from the realtime channel, see room.ts) and live edits that nobody has committed yet
// (from the database). Used on the server and in the browser.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { File as RepoFile } from '@/types/project';
import { parentOf } from './paths';
import type { Editing } from './room';

export interface Person {
  id: string;
  name: string;
  avatar: string | null;
}

/** Live edits of a file that are not in any commit. */
export interface Draft {
  path: string;
  editors: Person[];
}

export interface Activity {
  /** In this file, or anywhere inside this folder. */
  editing: Person[];
  hasDraft: boolean;
  /** Whose uncommitted changes there are. */
  draftBy: Person[];
}

/** The live edits not yet committed, as far as the caller may read the repository. */
export async function loadDrafts(supabase: Pick<SupabaseClient, 'rpc'>, projectId: string): Promise<Draft[]> {
  const { data, error } = await supabase.rpc('collab_drafts', { p_project_id: projectId });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: { path: string; editors: (Omit<Person, 'name'> & { name: string | null })[] | null }) => ({
    path: row.path,
    editors: (row.editors ?? []).map(({ id, name, avatar }) => ({ id, name: name ?? 'Someone', avatar })),
  }));
}

/**
 * Who is editing what, from what the channel claims: only people who can write, with the name
 * and avatar the server gave us, and only files that exist. In the order of `files`.
 */
export function whoEdits(claims: Editing[], writers: Person[], files: Pick<RepoFile, 'path' | 'type'>[]): { person: Person; path: string }[] {
  if (!claims.length) return [];
  const people = new Map(writers.map((person) => [person.id, person]));
  const byPath = new Map<string, Person[]>();
  for (const { userId, path } of claims) {
    const person = people.get(userId);
    if (person) byPath.set(path, [...(byPath.get(path) ?? []), person]);
  }
  return files.flatMap(({ path, type }) =>
    type === 'file' ? (byPath.get(path) ?? []).map((person) => ({ person, path })) : []
  );
}

/** For each file and folder with something going on in it, what that is. */
export function activityByPath(editing: { person: Person; path: string }[], drafts: Draft[]): Map<string, Activity> {
  const result = new Map<string, Activity>();
  const addAll = (people: Person[], more: Person[]) => {
    for (const person of more) if (!people.some(({ id }) => id === person.id)) people.push(person);
  };
  const update = (path: string, change: (activity: Activity) => void) => {
    for (let at = path; at; at = parentOf(at)) {
      let activity = result.get(at);
      if (!activity) result.set(at, (activity = { editing: [], hasDraft: false, draftBy: [] }));
      change(activity);
    }
  };
  for (const { person, path } of editing) update(path, (activity) => addAll(activity.editing, [person]));
  for (const { path, editors } of drafts) {
    update(path, (activity) => {
      activity.hasDraft = true;
      addAll(activity.draftBy, editors);
    });
  }
  return result;
}

/** "ada", "ada and bob", "ada, bob and 3 others" */
export function listNames(people: Person[]): string {
  const names = people.map(({ name }) => name);
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

export const draftText = ({ draftBy }: Activity) =>
  draftBy.length ? `Uncommitted changes by ${listNames(draftBy)}` : 'Uncommitted changes';

export const editingText = (people: Person[]) => `${listNames(people)} ${people.length === 1 ? 'is' : 'are'} editing`;
