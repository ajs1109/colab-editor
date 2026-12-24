import { AccountDetails } from './AccountDetails';
import { Projects } from './Projects';
import { redirect } from 'next/navigation';
import { getMyProjects } from '@/server/projects';
import { getMyProfile } from '@/server/users';

export default async function ProjectsPage() {
  const profile = await getMyProfile();
  if (!profile) redirect('/profile/setup');

  const projects = await getMyProjects();

  return (
    <div className="w-[90%] flex flex-col md:flex-row mx-auto p-8 gap-4">
      <div className="w-full md:w-72">
        <AccountDetails initialData={profile} />
      </div>
      <div className="flex-1">
        <Projects initialProjects={projects} />
      </div>
    </div>
  );
}
