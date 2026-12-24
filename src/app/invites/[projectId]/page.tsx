import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ROLES } from '@/app/[username]/[repo]/settings/members/roles';
import { withNext } from '@/app/auth/flow';
import { Button } from '@/components/ui/button';
import { isUuid } from '@/server/access';
import { getJoinedProjectPath, getMyInvitations } from '@/server/members';
import { createClient } from '@/utils/supabase/server';
import { InviteAnswer } from '../InviteAnswer';
import { SwitchAccount } from './SwitchAccount';

export const metadata: Metadata = {
  title: 'Invitation - Colab Editor',
  robots: { index: false },
};

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-lg px-4 py-10 sm:py-16">
      <div className="space-y-4 rounded-lg border border-border p-6">
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isUuid(projectId)) notFound();
  const path = `/invites/${projectId}`;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(withNext('/login', path));

  const invitations = await getMyInvitations(supabase);
  const invitation = invitations.find(({ project_id }) => project_id === projectId.toLowerCase());

  if (!invitation) {
    const joined = await getJoinedProjectPath(supabase, projectId);
    if (joined) redirect(joined);

    // The same whether the project doesn't exist, the invitation was withdrawn, or it is
    // for another address: which of these it is would tell strangers about the project.
    return (
      <Panel title="No invitation for this account">
        <p className="break-words text-sm">
          You are signed in{user.email && <> as <strong>{user.email}</strong></>}. There is no pending invitation here
          for this account.
        </p>
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
          {user.email && !user.email_confirmed_at && (
            <li>
              Your email address isn&apos;t confirmed yet. Open the link in the confirmation email first, then come back.
            </li>
          )}
          <li>
            An invitation sent by email only works for an account with exactly that address. If you got it at another
            address, sign in or sign up with that one.
          </li>
          <li>It may also have been answered or withdrawn. In that case, ask for a new one.</li>
        </ul>
        <div className="flex flex-wrap gap-2">
          <SwitchAccount path={path} />
          <Button variant="outline" asChild>
            <Link href="/projects">Go to your projects</Link>
          </Button>
        </div>
      </Panel>
    );
  }

  const project = `${invitation.owner_name}/${invitation.project_name}`;
  const role = ROLES.find(({ value }) => value === invitation.role);
  return (
    <Panel title="You're invited to a project">
      <p className="text-sm">
        <strong>{invitation.inviter_name ?? 'Someone'}</strong> invited you to{' '}
        <strong className="break-all">{project}</strong>.
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-muted p-3 text-sm">
        <dt className="text-muted-foreground">Your role</dt>
        <dd>
          {role?.label}: {role?.all}
        </dd>
        <dt className="text-muted-foreground">Signed in as</dt>
        <dd className="break-all">{user.email}</dd>
      </dl>
      {invitation.by_email && (
        <p className="text-sm text-muted-foreground">
          If you accept, the admins of this project will know that this email address belongs to your account.
        </p>
      )}
      <InviteAnswer projectId={invitation.project_id} project={project} leaveTo="/projects" />
    </Panel>
  );
}
