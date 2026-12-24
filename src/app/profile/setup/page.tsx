import { authNextPath } from '@/app/auth/flow';
import { ProfileSetupForm } from './ProfileSetupForm';

export default async function ProfileSetupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  return <ProfileSetupForm next={authNextPath(next)} />;
}
