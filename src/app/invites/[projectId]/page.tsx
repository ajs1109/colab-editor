import { notFound, redirect } from 'next/navigation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withNext } from '@/app/auth/flow';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { isUuid } from '@/server/access';
import { createClient } from '@/utils/supabase/server';
import { respondToInvite } from './actions';

interface Props {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ error?: string }>;
}

async function projectPath(supabase: SupabaseClient, projectId: string) {
  const { data: project } = await supabase
    .from('projects')
    .select('name, created_by')
    .eq('id', projectId)
    .maybeSingle();
  if (!project) return '/projects';
  const { data: owner } = await supabase
    .from('users')
    .select('name')
    .eq('id', project.created_by)
    .maybeSingle();
  return owner?.name
    ? `/${encodeURIComponent(owner.name)}/${encodeURIComponent(project.name)}`
    : '/projects';
}

export default async function InvitePage({ params, searchParams }: Props) {
  const { projectId } = await params;
  const { error: failed } = await searchParams;
  if (!isUuid(projectId)) notFound();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(withNext('/login', `/invites/${projectId}`));

  const { data: invitation, error } = await supabase
    .from('project_members')
    .select('role, invitationStatus')
    .eq('project_id', projectId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) throw error;

  if (invitation?.invitationStatus === 'accepted') {
    redirect(await projectPath(supabase, projectId));
  }
  if (invitation?.invitationStatus !== 'invited') notFound();

  // The name of a private project can't be read until the invitation is accepted.
  return (
    <div className="flex h-minus-135 items-center justify-center px-4 py-12">
      <Card className="w-96">
        <CardHeader>
          <CardTitle className="text-2xl">Project invitation</CardTitle>
          <CardDescription>
            You have been invited to join a project with <strong>{invitation.role}</strong> access.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {failed ? (
            <p role="alert" className="text-red-600">
              Something went wrong. Please try again.
            </p>
          ) : (
            <p>You will see the project once you accept.</p>
          )}
        </CardContent>
        <CardFooter className="gap-2">
          <form action={respondToInvite.bind(null, projectId, true)}>
            <Button type="submit">Accept</Button>
          </form>
          <form action={respondToInvite.bind(null, projectId, false)}>
            <Button type="submit" variant="outline">
              Decline
            </Button>
          </form>
        </CardFooter>
      </Card>
    </div>
  );
}
