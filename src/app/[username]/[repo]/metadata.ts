import 'server-only';

import type { Metadata } from 'next';
import { cache } from 'react';
import { SITE_NAME } from '@/app/site';
import { decodeParam, isUuid } from '@/server/access';
import { createClient } from '@/utils/supabase/server';

const PRIVATE: Metadata['robots'] = { index: false, follow: false };

/**
 * The repository as this visitor may see it, or null. Row-level security leaves out what
 * they may not read, so a private repository gives the same answer as one that doesn't exist.
 */
const findRepo = cache(async (username: string, repo: string) => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('projects')
    .select('id, name, description, is_public, owner:users!created_by!inner (name)')
    .eq('owner.name', decodeParam(username).toLowerCase())
    .ilike('name', decodeParam(repo).replace(/[\\%_]/g, '\\$&'));
  if (error) {
    // Not worth failing the page, which reports its own errors.
    console.error('Could not load the metadata of a repository:', error.message);
    return null;
  }
  // PostgREST has no way to escape "*", hence the second check.
  const found = data.find(({ name }) => name.toLowerCase() === decodeParam(repo).toLowerCase());
  return found ? { ...found, owner: (found.owner as unknown as { name: string }).name } : null;
});

type RepoParams = Promise<{ username: string; repo: string }>;

/** For all pages of a repository. Their own titles are put in front. */
export async function repoMetadata(params: RepoParams): Promise<Metadata> {
  const { username, repo } = await params;
  const found = await findRepo(username, repo);
  if (!found) return { title: { default: 'Page not found', template: `%s · ${SITE_NAME}` } };
  const title = `${found.owner}/${found.name}`;
  return {
    title: { default: title, template: `%s · ${title} · ${SITE_NAME}` },
    description: found.description || `${title} on ${SITE_NAME}`,
    ...(!found.is_public && { robots: PRIVATE }),
  };
}

/** The title of one commit's page: the first line of its message. */
export async function commitMetadata(params: RepoParams, commitId: string): Promise<Metadata> {
  const { username, repo } = await params;
  const found = await findRepo(username, repo);
  if (!found || !isUuid(commitId)) return {};
  const supabase = await createClient();
  const { data } = await supabase
    .from('commits')
    .select('message')
    .eq('project_id', found.id)
    .eq('id', commitId)
    .maybeSingle();
  const summary = data?.message?.trim().split('\n')[0];
  return data ? { title: summary || `Commit ${commitId.slice(0, 7)}` } : {};
}
