import type { Metadata } from 'next';
import { getMembers, getPendingInvitations } from '@/server/members';
import { loadSettings } from '../load';
import { InviteForm } from './InviteForm';
import { MemberList } from './MemberList';

export const metadata: Metadata = { title: 'Members', robots: { index: false } };

export default async function MembersPage({
  params,
}: {
  params: Promise<{ username: string; repo: string }>;
}) {
  const { username, repo } = await params;
  const { opened, project } = await loadSettings(username, repo);
  const [members, invitations] = await Promise.all([getMembers(opened), getPendingInvitations(opened)]);
  const { name, is_public, creator } = project.repository;

  return (
    <>
      <h1 className="sr-only">Members</h1>
      <InviteForm owner={creator.name} repo={name} projectId={opened.access.projectId} />
      <MemberList
        owner={creator.name}
        repo={name}
        isPublic={is_public}
        currentUserId={opened.access.userId!}
        members={members}
        invitations={invitations}
      />
    </>
  );
}
