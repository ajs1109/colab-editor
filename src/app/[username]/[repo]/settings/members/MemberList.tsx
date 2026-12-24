'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Mail } from 'lucide-react';
import ConfirmDialog from '@/components/ConfirmDialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { apiRequest } from '@/lib/api-request';
import type { Member, MemberRole, PendingInvitation } from '@/server/members';
import { ErrorMessage, focusSection, Section, selectStyles } from '../ui';
import { ROLES } from './roles';

interface Props {
  owner: string;
  repo: string;
  isPublic: boolean;
  currentUserId: string;
  members: Member[];
  invitations: PendingInvitation[];
}

type Part = 'members' | 'invitations';
/** Something to confirm first. */
interface Question {
  title: string;
  description: string;
  confirmText: string;
  action: () => void;
}

// In UTC, so that the server and the browser print the same day.
const formatDate = (date: string) =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date));

export function MemberList({ owner, repo, isPublic, currentUserId, members, invitations }: Props) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ part: Part; message: string } | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [asking, setAsking] = useState(false); // apart from the text, which stays while the dialog fades out
  // Shown until the refreshed list arrives.
  const [newRoles, setNewRoles] = useState<Record<string, MemberRole>>({});
  useEffect(() => setNewRoles({}), [members, invitations]);

  const repoUrl = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const urlOf = (id: string) => `/api/repo${repoUrl}/members/${id}`;
  const errorOf = (part: Part) => (error?.part === part ? error.message : null);

  const ask = (next: Question) => {
    setQuestion(next);
    setAsking(true);
  };

  const run = async (part: Part, id: string, request: ReturnType<typeof apiRequest>, done: string) => {
    setBusy(id);
    setError(null);
    const result = await request;
    setBusy(null);
    if (result.ok) toast({ title: done });
    else setError({ part, message: result.error });
    return result.ok;
  };

  const changeRole = async (part: Part, id: string, name: string, role: MemberRole) => {
    const own = members.some((member) => member.id === id && member.user.id === currentUserId);
    const change = async () => {
      setNewRoles((roles) => ({ ...roles, [id]: role }));
      const ok = await run(part, id, apiRequest('PATCH', urlOf(id), { role }), `Changed the role of ${name}`);
      if (ok && own) router.replace(repoUrl); // no longer allowed on this page
      else if (!ok) setNewRoles(({ [id]: _failed, ...roles }) => roles);
      router.refresh();
    };
    if (!own) return change();
    ask({
      title: 'Give up admin access?',
      description: 'You will no longer be able to open these settings. Only another admin can make you one again.',
      confirmText: 'Change my role',
      action: () => void change(),
    });
  };

  const remove = async (part: Part, id: string, done: string, isSelf = false) => {
    if (!(await run(part, id, apiRequest('DELETE', urlOf(id)), done))) return;
    if (isSelf) {
      router.replace(isPublic ? repoUrl : '/projects');
    } else {
      focusSection(part);
    }
    router.refresh();
  };

  const roleSelect = (part: Part, id: string, name: string, role: MemberRole) => (
    <select
      aria-label={`Role of ${name}`}
      value={newRoles[id] ?? role}
      disabled={busy !== null}
      onChange={(e) => void changeRole(part, id, name, e.target.value as MemberRole)}
      className={selectStyles}
    >
      {ROLES.map(({ value, label }) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );

  const rowStyles = 'flex flex-wrap items-center gap-x-3 gap-y-2 p-3 sm:px-4';
  const actionsStyles = 'ml-auto flex items-center gap-2';

  return (
    <>
      <Section id="members" title={`Members (${members.length})`}>
        <ErrorMessage>{errorOf('members')}</ErrorMessage>
        <ul className="list-none divide-y divide-border rounded-lg border border-border">
          {members.map(({ id, user, role }) => {
            const isSelf = user.id === currentUserId;
            return (
              <li key={user.id} className={rowStyles}>
                <Avatar className="h-9 w-9">
                  {user.avatar && <AvatarImage src={user.avatar} alt="" />}
                  <AvatarFallback>{user.name.charAt(0).toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1 basis-16">
                  <Link href={`/u/${encodeURIComponent(user.name)}`} className="break-all text-sm font-medium hover:underline">
                    {user.name}
                  </Link>
                  {isSelf && <span className="text-sm text-muted-foreground"> (you)</span>}
                </div>
                <div className={actionsStyles}>
                  {role === 'owner' || !id ? (
                    <span className="px-3 text-sm text-muted-foreground">Owner</span>
                  ) : (
                    <>
                      {roleSelect('members', id, user.name, role)}
                      <Button
                        variant="outline"
                        disabled={busy !== null}
                        aria-label={isSelf ? 'Leave this project' : `Remove ${user.name}`}
                        onClick={() =>
                          ask({
                            title: isSelf ? 'Leave this project?' : `Remove ${user.name}?`,
                            description: isSelf
                              ? `You will lose your access to ${owner}/${repo}. An admin has to invite you again if you want to come back.`
                              : `${user.name} will lose access to ${owner}/${repo} at once. Their commits stay.`,
                            confirmText: isSelf ? 'Leave' : 'Remove',
                            action: () =>
                              void remove('members', id, isSelf ? `You left ${owner}/${repo}` : `Removed ${user.name}`, isSelf),
                          })
                        }
                      >
                        {isSelf ? 'Leave' : 'Remove'}
                      </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </Section>

      <Section id="invitations" title={`Pending invitations (${invitations.length})`}>
        <ErrorMessage>{errorOf('invitations')}</ErrorMessage>
        {invitations.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Nobody is waiting to answer an invitation.
          </p>
        ) : (
          <ul className="list-none divide-y divide-border rounded-lg border border-border">
            {invitations.map(({ id, username, email, role, invited_at, invited_by }) => {
              const name = username ?? email ?? 'Unknown';
              return (
                <li key={id} className={rowStyles}>
                  <Avatar className="h-9 w-9">
                    <AvatarFallback>
                      {username ? username.charAt(0).toUpperCase() : <Mail className="h-4 w-4" aria-hidden />}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="break-all text-sm font-medium">{name}</p>
                    <p className="text-xs text-muted-foreground">
                      Invited{invited_by && ` by ${invited_by}`}
                      {invited_at && ` on ${formatDate(invited_at)}`}
                    </p>
                  </div>
                  <div className={actionsStyles}>
                    {roleSelect('invitations', id, name, role)}
                    <Button
                      variant="outline"
                      disabled={busy !== null}
                      aria-label={`Cancel the invitation of ${name}`}
                      onClick={() => void remove('invitations', id, `Cancelled the invitation of ${name}`)}
                    >
                      Cancel
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        onConfirm={() => question?.action()}
        title={question?.title ?? ''}
        description={question?.description ?? ''}
        confirmText={question?.confirmText}
        confirmVariant="destructive"
      />
    </>
  );
}
