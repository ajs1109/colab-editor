// Loads a repository's files, at the latest commit or at a given one, for both pages
// that show them. A server component.
import { notFound } from 'next/navigation';
import { BookOpen } from 'lucide-react';
import { type Draft, loadDrafts, type Person } from '@/components/repo/activity';
import { MarkdownView } from '@/components/repo/MarkdownView';
import { withTimeLimit } from '@/server/time-limit';
import { findReadme, pathHref } from '@/components/repo/paths';
import { decodeParam, isUuid, openRepo, orNotFound } from '@/server/access';
import { getCommitSummary } from '@/server/commits';
import { getProject, listFiles } from '@/server/projects';
import { getFileAtCommit } from '@/utils/supabase/repo-files';
import Content from './Content';
import RepositoryLayout from './repoLayout';

// Rendering Markdown takes a while; nobody reads this much on the front page.
const MAX_README_BYTES = 300_000;
const README_TIME_MS = 2_000;

interface RepoBrowserProps {
  /** Still URL-encoded. */
  username: string;
  repo: string;
  /** The commit to show the files of; the latest one if left out. */
  commitId?: string;
}

export async function RepoBrowser({ username, repo: repoName, commitId }: RepoBrowserProps) {
  if (commitId !== undefined && !isUuid(commitId)) notFound();
  const opened = await orNotFound(openRepo(decodeParam(username), decodeParam(repoName)));
  const project = await orNotFound(getProject(opened));
  const { repository, permissions } = project;
  const repo = { owner: repository.creator.name, name: repository.name };

  // One fixed commit for everything, in case a new one lands meanwhile.
  const shownId = commitId ?? repository.head_commit_id;
  const [files, commit, drafts] = shownId
    ? await orNotFound(
        Promise.all([
          listFiles(opened, shownId),
          getCommitSummary(opened, shownId),
          // They belong to the latest version, and the page works without them.
          commitId ? [] : loadDrafts(opened.supabase, opened.access.projectId).catch((error): Draft[] => {
            console.error('Could not read the live drafts:', error);
            return [];
          }),
        ])
      )
    : [[], null, []];

  const canEdit = ({ role }: { role: string }) => role === 'write' || role === 'admin';
  const writers: Person[] = [repository.creator, ...repository.members.filter(canEdit)].map(({ id, name, avatar }) => ({
    id, name, avatar,
  }));

  const readme = findReadme(files);
  const isTooLong = (readme?.size ?? 0) > MAX_README_BYTES;
  const source =
    readme && !isTooLong
      ? (await orNotFound(getFileAtCommit(opened.supabase, opened.access.projectId, readme.path, shownId!)))?.content
      : null;

  return (
    <RepositoryLayout repoData={project}>
      <Content
        repo={repo}
        files={files}
        commit={commit}
        atCommit={commitId ? { isLatest: commitId === repository.head_commit_id } : undefined}
        canWrite={permissions.write}
        isClosed={repository.closed}
        projectId={repository.id}
        isSignedIn={!!opened.access.userId}
        writers={writers}
        drafts={drafts}
        readme={
          readme &&
          (isTooLong || source?.trim()) && (
            <section aria-label="Readme" className="rounded-lg border bg-card">
              <h2 className="flex items-center gap-2 border-b px-4 py-3 text-sm font-medium">
                <BookOpen className="h-4 w-4 text-muted-foreground" aria-hidden />
                {readme.name}
              </h2>
              {isTooLong ? (
                <p className="p-6 text-sm text-muted-foreground">
                  This file is too long to show here. Open it from the list above.
                </p>
              ) : (
                <MarkdownView
                  run={(work) => withTimeLimit(README_TIME_MS, work)}
                  source={source!}
                  fileHref={(path) => pathHref(repo, path, commitId)}
                  className="p-4 sm:p-6"
                />
              )}
            </section>
          )
        }
      />
    </RepositoryLayout>
  );
}
