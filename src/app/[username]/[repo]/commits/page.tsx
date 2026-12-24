import type { Metadata } from 'next';
import CommitHistory from '@/components/repo/CommitHistory';
import { parsePage } from '@/components/repo/history';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import { getCommits } from '@/server/commits';
import { getProject } from '@/server/projects';
import RepositoryLayout from '../repoLayout';

export const metadata: Metadata = { title: 'Commits' };

const PAGE_SIZE = 20;

export default async function CommitsPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; repo: string }>;
  searchParams: Promise<{ page?: string | string[]; committer?: string | string[] }>;
}) {
  const { username, repo } = await params;
  const query = await searchParams;
  const page = parsePage(query.page);
  // Usernames are lower case.
  const committer = [query.committer].flat()[0]?.trim().toLowerCase() || undefined;

  const opened = await orNotFound(openRepo(decodeParam(username), decodeParam(repo)));
  const [project, history] = await orNotFound(
    Promise.all([getProject(opened), getCommits(opened, page, PAGE_SIZE, committer)])
  );
  const { name, creator, members } = project.repository;

  return (
    <RepositoryLayout repoData={project}>
      <main className="container px-4 py-6 sm:px-8">
        <CommitHistory
          repo={{ owner: creator.name, name }}
          commits={history.commits}
          total={history.total}
          page={page}
          pageCount={Math.ceil(history.total / PAGE_SIZE)}
          committer={committer}
          people={[creator, ...members.filter((member) => member.id !== creator.id)]}
        />
      </main>
    </RepositoryLayout>
  );
}
