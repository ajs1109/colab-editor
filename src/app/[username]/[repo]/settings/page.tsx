import type { Metadata } from 'next';
import { GeneralSettings } from './GeneralSettings';
import { loadSettings } from './load';

export const metadata: Metadata = { title: 'Settings', robots: { index: false } };

export default async function SettingsPage({
  params,
}: {
  params: Promise<{ username: string; repo: string }>;
}) {
  const { username, repo } = await params;
  const { opened, project } = await loadSettings(username, repo);
  const { id, name, description, is_public, closed, creator } = project.repository;

  return (
    <GeneralSettings
      key={`${id}/${name}`}
      owner={creator.name}
      name={name}
      description={description}
      isPublic={is_public}
      closed={closed}
      isOwner={opened.access.userId === opened.access.ownerId}
    />
  );
}
