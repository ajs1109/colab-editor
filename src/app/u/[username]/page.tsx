import { FolderGit2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { ProfileCard } from '@/app/profile/ProfileCard';
import { EmptyState } from '@/app/projects/components/EmptyState';
import { ProjectRow } from '@/app/projects/components/ProjectRow';
import { Button } from '@/components/ui/button';
import { decodeParam } from '@/server/access';
import { getProjectsOf } from '@/server/projects';
import { getPublicProfile } from '@/server/users';

interface Props {
  params: Promise<{ username: string }>;
}

// Once per request, for the metadata and the page.
const findProfile = cache((username: string) => getPublicProfile(decodeParam(username)));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await findProfile((await params).username);
  if (found.status !== 'found') return { title: 'User not found' };
  const { name, description } = found.profile;
  return { title: name, description: description || `Projects of ${name}` };
}

// Open to signed-out visitors.
export default async function PublicProfilePage({ params }: Props) {
  const found = await findProfile((await params).username);
  if (found.status === 'missing') notFound();
  if (found.status === 'renamed') redirect(`/u/${encodeURIComponent(found.username)}`);

  const { profile, isOwnProfile } = found;
  const projects = await getProjectsOf(profile);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-8 sm:px-6 md:flex-row">
      <aside className="md:w-60 md:shrink-0">
        <ProfileCard user={profile} isPageTitle>
          {isOwnProfile && (
            <Button variant="outline" size="sm" asChild className="w-full">
              <Link href="/profile">Edit profile</Link>
            </Button>
          )}
        </ProfileCard>
      </aside>
      <main className="min-w-0 flex-1">
        <h2 className="mb-4 text-xl font-semibold">
          Projects <span className="text-base font-normal text-muted-foreground">{projects.length}</span>
        </h2>
        {projects.length > 0 ? (
          <ul className="list-none divide-y rounded-lg border">
            {projects.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={FolderGit2} title="No projects to show">
            {isOwnProfile
              ? 'You have not created any projects yet.'
              : `${profile.name} has no public projects.`}
          </EmptyState>
        )}
      </main>
    </div>
  );
}
