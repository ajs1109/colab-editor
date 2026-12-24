'use client';

import { FolderGit2, Plus, SearchX, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';
import type { MyProject } from '@/server/projects';
import { projects as api } from '@/utils/projects';
import { EmptyState } from './components/EmptyState';
import { ProjectActionDialog } from './components/ProjectActionDialog';
import { ProjectMenu, type PendingAction } from './components/ProjectMenu';
import { ProjectRow } from './components/ProjectRow';
import { filterByState, searchProjects, sortProjects, type SortOrder, type StateFilter } from './list';

type Tab = 'owned' | 'shared';

const STATES: { value: StateFilter; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
];
const NEW_PROJECT = (
  <Button asChild className="bg-green-700 text-white hover:bg-green-800">
    <Link href="/new-project">
      <Plus className="mr-2 h-4 w-4" aria-hidden />
      New project
    </Link>
  </Button>
);
const DONE = { close: 'Project closed', reopen: 'Project reopened', delete: 'Project deleted' };

export function Projects({ initialProjects }: { initialProjects: MyProject[] }) {
  const [projects, setProjects] = useState(initialProjects);
  const [tab, setTab] = useState<Tab>('owned');
  const [term, setTerm] = useState('');
  const [state, setState] = useState<StateFilter>('open');
  const [order, setOrder] = useState<SortOrder>('active');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const { toast } = useToast();

  // The server's answer after router.refresh().
  useEffect(() => setProjects(initialProjects), [initialProjects]);

  const lists = useMemo(
    () => ({
      owned: projects.filter(({ role }) => role === 'owner'),
      shared: projects.filter(({ role }) => role !== 'owner'),
    }),
    [projects]
  );
  const found = useMemo(() => searchProjects(lists[tab], term), [lists, tab, term]);
  const shown = useMemo(() => sortProjects(filterByState(found, state), order), [found, state, order]);

  const run = async ({ kind, project }: PendingAction) => {
    const owner = project.owner.name ?? '';
    if (kind === 'delete') await api.delete(owner, project.name);
    else await api.setClosed(owner, project.name, kind === 'close');

    setProjects((all) =>
      kind === 'delete'
        ? all.filter(({ id }) => id !== project.id)
        : all.map((other) => (other.id === project.id ? { ...other, closed: kind === 'close' } : other))
    );
    setPending(null);
    toast({ title: DONE[kind], description: `${owner}/${project.name}`, duration: 4000 });
    router.refresh();
  };

  const renderList = () => {
    if (!lists[tab].length) {
      return tab === 'owned' ? (
        <EmptyState icon={FolderGit2} title="You don't have any projects yet" action={NEW_PROJECT}>
          A project holds your files and their history. Invite others to edit them together, live.
        </EmptyState>
      ) : (
        <EmptyState icon={Users} title="Nothing has been shared with you yet">
          Projects show up here once you accept an invitation from their owner.
        </EmptyState>
      );
    }
    if (!shown.length) {
      const reset = () => {
        setTerm('');
        setState('all');
        searchRef.current?.focus();
      };
      return (
        <EmptyState
          icon={SearchX}
          title={
            term.trim() ? 'No projects match your search' : `No ${state === 'all' ? '' : `${state} `}projects`
          }
          action={
            <Button variant="outline" onClick={reset}>
              Show all projects
            </Button>
          }
        >
          {term.trim() && state !== 'all' && found.length > 0
            ? `There are matches among your ${state === 'open' ? 'closed' : 'open'} projects.`
            : null}
        </EmptyState>
      );
    }
    return (
      <ul className="list-none divide-y rounded-lg border">
        {shown.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            showOwner={tab === 'shared'}
            role={tab === 'shared' ? project.role : undefined}
            actions={<ProjectMenu project={project} onAction={setPending} />}
          />
        ))}
      </ul>
    );
  };

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Your projects</h1>
        {NEW_PROJECT}
      </div>
      <TabsList className="h-auto">
        {(['owned', 'shared'] as const).map((value) => (
          <TabsTrigger key={value} value={value} className="gap-2">
            {value === 'owned' ? 'Owned' : 'Shared with me'}
            <span className="rounded-full bg-slate-200 px-1.5 text-xs tabular-nums dark:bg-slate-700">
              {lists[value].length}
            </span>
          </TabsTrigger>
        ))}
      </TabsList>

      {lists[tab].length > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-2 gap-y-3 sm:gap-x-3">
          <Input
            ref={searchRef}
            type="search"
            aria-label="Search projects"
            placeholder="Search projects"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            className="basis-full sm:min-w-[12rem] sm:flex-1 sm:basis-0"
          />
          <div role="group" aria-label="Show" className="flex rounded-md border p-0.5">
            {STATES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={state === value}
                onClick={() => setState(value)}
                className={cn(
                  'rounded px-1.5 py-1.5 sm:px-3 text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  state === value
                    ? 'bg-secondary font-medium text-secondary-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {label} <span className="text-xs text-muted-foreground">{filterByState(found, value).length}</span>
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="sr-only sm:not-sr-only">Sort</span>
            <select
              value={order}
              onChange={(event) => setOrder(event.target.value as SortOrder)}
              className="h-10 rounded-md border border-input bg-background px-1 text-sm sm:px-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="active">Recently updated</option>
              <option value="newest">Newest</option>
              <option value="name">Name</option>
            </select>
          </label>
        </div>
      )}

      <p role="status" className="sr-only">
        {lists[tab].length > 0 && `${shown.length} ${shown.length === 1 ? 'project' : 'projects'} shown`}
      </p>
      {(['owned', 'shared'] as const).map((value) => (
        <TabsContent key={value} value={value} className="mt-4">
          {renderList()}
        </TabsContent>
      ))}

      {pending && (
        <ProjectActionDialog
          action={pending}
          onConfirm={() => run(pending)}
          onClose={() => setPending(null)}
          onReturnFocus={() =>
            (document.getElementById(`menu-${pending.project.id}`) ?? searchRef.current)?.focus()
          }
        />
      )}
    </Tabs>
  );
}
