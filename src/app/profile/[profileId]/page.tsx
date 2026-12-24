import { notFound } from 'next/navigation';
import { getPublicProfile } from '@/server/users';
import { ProfileView } from './ProfileView';

export default async function ProfileViewingPage({
  params,
}: {
  params: Promise<{ profileId: string }>;
}) {
  const { profileId } = await params;
  const found = await getPublicProfile(profileId);
  if (!found) notFound();

  return <ProfileView user={found.profile} isOwnProfile={found.isOwnProfile} />;
}
