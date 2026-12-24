// app/[username]/[repo]/page.tsx
import { decodeParam, openRepo, orNotFound } from "@/server/access";
import { getProject, listFiles } from "@/server/projects";
import Content from "./Content";
import RepositoryLayout from "./repoLayout";

export default async function RepositoryPage({
  params,
}: {
  params: Promise<{ username: string; repo: string }>;
}) {
  const { username, repo } = await params;
  const opened = await orNotFound(openRepo(decodeParam(username), decodeParam(repo)));
  const project = await orNotFound(getProject(opened));
  // Listed at the commit the viewer loads files from, in case a new one lands meanwhile.
  const files = await orNotFound(
    listFiles(opened, project.repository.head_commit_id ?? undefined)
  );

  return (
    <RepositoryLayout repoData={project}>
      <Content
        files={files}
        permissions={project.permissions}
        repo={project.repository}
        username={project.repository.creator.name}
      />
    </RepositoryLayout>
  );
}
