import { notFound, redirect } from 'next/navigation';
import { getUsername } from '@/server/users';

// Older links to a profile have the account's id.
export default async function ProfileByIdPage({
  params,
}: {
  params: Promise<{ profileId: string }>;
}) {
  const username = await getUsername((await params).profileId);
  if (!username) notFound();
  redirect(`/u/${encodeURIComponent(username)}`);
}
