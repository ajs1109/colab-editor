// app/[username]/[repo]/commit/[commit_id]/page.tsx
import { CommitDetails } from '@/components/repo/CommitDetails';
import { decodeParam, openRepo, orNotFound } from '@/server/access';
import { getCommit } from '@/server/commits';
import { getProject } from '@/server/projects';
import RepositoryLayout from '../../repoLayout';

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
  const { repository, permissions } = project;

  return (
    <RepositoryLayout repoData={project}>
      <div className="container py-8">
        <CommitDetails
          commit={commit}
          changes={changes}
          repo={repository.name}
          username={repository.creator.name}
          permissions={permissions}
        />
      </div>
    </RepositoryLayout>
  );
}
