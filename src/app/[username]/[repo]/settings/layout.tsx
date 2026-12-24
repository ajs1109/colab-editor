import { repoPath } from '@/server/members';
import RepositoryLayout from '../repoLayout';
import { loadSettings } from './load';
import { SettingsNav } from './SettingsNav';

export default async function SettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ username: string; repo: string }>;
}) {
  const { username, repo } = await params;
  const { project } = await loadSettings(username, repo);
  const { creator, name } = project.repository;

  return (
    <RepositoryLayout repoData={project}>
      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 md:flex-row md:gap-10 md:px-8 md:py-8">
        <SettingsNav base={`${repoPath(creator.name, name)}/settings`} />
        <main className="flex min-w-0 flex-1 flex-col gap-8">{children}</main>
      </div>
    </RepositoryLayout>
  );
}
