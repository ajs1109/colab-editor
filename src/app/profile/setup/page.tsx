import type { Metadata } from 'next';
import { authNextPath } from '@/app/auth/flow';
import { ProfileSetupForm } from './ProfileSetupForm';

export const metadata: Metadata = { title: 'Choose a username', robots: { index: false } };

export default async function ProfileSetupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  return <ProfileSetupForm next={authNextPath(next)} />;
}
