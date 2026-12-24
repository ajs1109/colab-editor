import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { roleLabel } from '@/app/[username]/[repo]/settings/members/roles';
import { Section } from '@/app/[username]/[repo]/settings/ui';
import { withNext } from '@/app/auth/flow';
import { getMyInvitations, getMyMemberships } from '@/server/members';
import { repoPath } from '@/utils/projects';
import { createClient } from '@/utils/supabase/server';
import { InviteAnswer } from './InviteAnswer';
import { LeaveButton } from './LeaveButton';

export const metadata: Metadata = { title: 'Invitations', robots: { index: false } };

const rowStyles = 'flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between';
const listStyles = 'list-none divide-y divide-border rounded-lg border border-border';
const emptyStyles = 'rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground';

export default async function InvitesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(withNext('/login', '/invites'));
  const [invitations, memberships] = await Promise.all([getMyInvitations(supabase), getMyMemberships()]);

  return (
    <main className="mx-auto max-w-3xl space-y-8 px-4 py-8">
      <h1 className="text-2xl font-semibold">Invitations</h1>
      <Section id="pending" title="Waiting for your answer">
        {invitations.length === 0 ? (
          <p className={emptyStyles}>You have no pending invitations.</p>
        ) : (
          <ul className={listStyles}>
            {invitations.map((invitation) => (
              <li key={invitation.project_id} className={rowStyles}>
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium">
                    {invitation.owner_name}/{invitation.project_name}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {invitation.inviter_name ?? 'Someone'} invited you with {roleLabel(invitation.role).toLowerCase()} access.{' '}
                    <Link href={`/invites/${invitation.project_id}`} className="underline underline-offset-2">
                      Details
                    </Link>
                  </p>
                </div>
                <InviteAnswer
                  projectId={invitation.project_id}
                  project={`${invitation.owner_name}/${invitation.project_name}`}
                />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="joined" title="Projects you joined" description="Projects of other people that you are a member of.">
        {memberships.length === 0 ? (
          <p className={emptyStyles}>You haven&apos;t joined any projects yet.</p>
        ) : (
          <ul className={listStyles}>
            {memberships.map(({ id, role, owner, project }) => (
              <li key={id} className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <Link href={repoPath(owner, project)} className="break-all text-sm font-medium hover:underline">
                    {owner}/{project}
                  </Link>
                  <p className="text-sm text-muted-foreground">{roleLabel(role)} access</p>
                </div>
                <LeaveButton id={id} owner={owner} project={project} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </main>
  );
}
