import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ProfileCard } from '@/app/profile/ProfileCard';
import { Button } from '@/components/ui/button';
import { getMyProjects } from '@/server/projects';
import { getMyProfile } from '@/server/users';
import Link from 'next/link';
import { Projects } from './Projects';

export const metadata: Metadata = { title: 'Your projects', robots: { index: false } };

export default async function ProjectsPage() {
  const [profile, projects] = await Promise.all([getMyProfile(), getMyProjects()]);
  if (!profile) redirect('/profile/setup?next=/projects');

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-8 sm:px-6 md:flex-row">
      <aside className="hidden md:block md:w-60 md:shrink-0">
        <ProfileCard user={profile}>
          <Button variant="outline" size="sm" asChild className="w-full">
            <Link href="/profile">Edit profile</Link>
          </Button>
        </ProfileCard>
      </aside>
      <main className="min-w-0 flex-1">
        <Projects initialProjects={projects} />
      </main>
    </div>
  );
}
