import 'server-only';

import { cache } from 'react';
import { notFound } from 'next/navigation';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import { getProject } from '@/server/projects';

/**
 * Opens a repository for its settings pages: a 404 for anyone who isn't an admin of it.
 * The layout and every page call this, since a layout isn't rendered again on navigation.
 */
export const loadSettings = cache(async (username: string, repo: string) => {
  const opened = await orNotFound(openRepo(decodeParam(username), decodeParam(repo)));
  if (!opened.access.permissions.admin) notFound();
  return { opened, project: await orNotFound(getProject(opened)) };
});
