import { expect, it } from 'vitest';
import type { MyProject } from '@/server/projects';
import { filterByState, formatDate, projectActions, searchProjects, sortProjects } from './list';

const project = (name: string, more: Partial<MyProject> = {}): MyProject => ({
  id: name, name, description: '', is_public: true, closed: false, role: 'owner',
  created_at: '2026-01-01T00:00:00Z', active_at: '2026-01-01T00:00:00Z', owner: { id: 'u', name: 'ada' }, ...more,
});
const names = (projects: MyProject[]) => projects.map(({ name }) => name);

it('searches names, descriptions and owners, whatever is missing', () => {
  const all = [
    project('Engine', { description: 'Notes on computing' }),
    project('poems', { description: null as any, owner: { id: 'x', name: null } }),
  ];
  expect(names(searchProjects(all, ''))).toEqual(['Engine', 'poems']);
  expect(names(searchProjects(all, ' engine NOTES '))).toEqual(['Engine']);
  expect(names(searchProjects(all, 'ada/eng'))).toEqual(['Engine']);
  expect(names(searchProjects(all, 'poem'))).toEqual(['poems']);
  expect(searchProjects(all, 'null')).toEqual([]);
});

it('filters by state', () => {
  const all = [project('a'), project('b', { closed: true })];
  expect([names(filterByState(all, 'open')), names(filterByState(all, 'closed')), names(filterByState(all, 'all'))])
    .toEqual([['a'], ['b'], ['a', 'b']]);
});

it('sorts without changing its input', () => {
  const all = [
    project('b10', { created_at: '2026-01-03T00:00:00Z' }),
    project('B2', { active_at: '2026-01-05T00:00:00Z' }),
    project('a'),
  ];
  expect(names(sortProjects(all, 'name'))).toEqual(['a', 'B2', 'b10']);
  expect(names(sortProjects(all, 'newest'))).toEqual(['b10', 'a', 'B2']);
  expect(names(sortProjects(all, 'active'))).toEqual(['B2', 'a', 'b10']);
  expect(names(all)).toEqual(['b10', 'B2', 'a']);
});

it('offers actions by role', () => {
  const offered = (role: MyProject['role']) => projectActions({ role });
  expect(offered('owner')).toEqual({ settings: true, close: true, delete: true });
  expect(offered('admin')).toEqual({ settings: true, close: true, delete: false });
  for (const role of ['write', 'read'] as const) {
    expect(offered(role)).toEqual({ settings: false, close: false, delete: false });
  }
});

it('formats dates the same everywhere', () => {
  expect(formatDate('2026-12-24T23:30:00-05:00')).toBe('Dec 25, 2026');
  expect(formatDate('nonsense')).toBe('');
});
