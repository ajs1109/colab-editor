// app/[username]/[repo]/commits/page.tsx
import type { ComponentProps } from 'react';
import CommitHistory from '@/components/repo/CommitHistory';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import { getCommits } from '@/server/commits';
import { getProject } from '@/server/projects';
import RepositoryLayout from '../repoLayout';

type HistoryProps = ComponentProps<typeof CommitHistory>;

export default async function CommitsPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; repo: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { username, repo } = await params;
  const { page } = await searchParams;
  const pageNumber = Math.min(Math.max(parseInt(String(page), 10) || 1, 1), 1_000_000);

  const opened = await orNotFound(openRepo(decodeParam(username), decodeParam(repo)));
  const [project, history] = await orNotFound(
    Promise.all([getProject(opened), getCommits(opened, pageNumber)])
  );
  const { repository } = project;

  return (
    <RepositoryLayout repoData={project}>
      <div className="container py-8">
        <div className="mt-6">
          <CommitHistory
            // CommitHistory's types ask for more than it shows, such as emails.
            commits={history.commits as unknown as HistoryProps['commits']}
            members={repository.members as unknown as HistoryProps['members']}
            repo={repository.name}
            username={repository.creator.name}
          />
        </div>
      </div>
    </RepositoryLayout>
  );
}
