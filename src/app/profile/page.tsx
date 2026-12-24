import { redirect } from 'next/navigation';
import { getMyProfile } from '@/server/users';
import { ProfileForm } from './ProfileForm';

export default async function ProfilePage() {
  const profile = await getMyProfile();
  if (!profile) redirect('/profile/setup?next=/profile');

  return <ProfileForm initialData={profile} />;
}
