import type { Metadata } from 'next';
import { CommitDetails } from '@/components/repo/CommitDetails';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import { getCommit } from '@/server/commits';
import { getProject } from '@/server/projects';
import RepositoryLayout from '../../repoLayout';
import { commitMetadata } from '../../metadata';

export async function generateMetadata({ params }: { params: Promise<{ username: string; repo: string; commit_id: string }> }): Promise<Metadata> {
  return commitMetadata(params, (await params).commit_id);
}

export default async function CommitPage({
  params,
}: {
  params: Promise<{ username: string; repo: string; commit_id: string }>;
}) {
  const { username, repo, commit_id } = await params;
  const opened = await orNotFound(openRepo(decodeParam(username), decodeParam(repo)));
  const [project, { commit, changes }] = await orNotFound(
    Promise.all([getProject(opened), getCommit(opened, commit_id)])
  );
  const { creator, name } = project.repository;

  return (
    <RepositoryLayout repoData={project}>
      <main className="container px-4 py-6 sm:px-8">
        <CommitDetails repo={{ owner: creator.name, name }} commit={commit} changes={changes} />
      </main>
    </RepositoryLayout>
  );
}
