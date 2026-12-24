import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMyProfile } from '@/server/users';
import { ProfileForm } from '../ProfileForm';

export const metadata: Metadata = { title: 'Edit profile', robots: { index: false } };

export default async function ProfilePage() {
  const profile = await getMyProfile();
  if (!profile?.name) redirect('/profile/setup?next=/profile');

  return <ProfileForm profile={profile} />;
}
