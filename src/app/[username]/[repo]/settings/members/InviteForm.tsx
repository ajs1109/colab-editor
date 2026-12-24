'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest } from '@/lib/api-request';
import type { MemberRole } from '@/server/members';
import { ErrorMessage, Section, selectStyles } from '../ui';
import { ROLES } from './roles';

type EmailOutcome = 'sent' | 'failed' | 'not_configured' | 'none';

const OUTCOMES: Record<EmailOutcome, (who: string) => string> = {
  sent: (who) => `Invited ${who} and sent them an email.`,
  failed: (who) => `Invited ${who}, but the email could not be sent. Send them this link yourself:`,
  not_configured: (who) => `Invited ${who}. No email was sent, because email isn't set up on this site. Send them this link yourself:`,
  none: (who) => `Invited ${who}. The invitation is waiting in their user menu; no email was sent.`,
};

export function InviteForm({ owner, repo, projectId }: { owner: string; repo: string; projectId: string }) {
  const router = useRouter();
  const [who, setWho] = useState('');
  const [role, setRole] = useState<MemberRole>('read');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invited, setInvited] = useState<{ who: string; email: EmailOutcome } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setInvited(null);
    // "@ada" is a username, "ada@example.com" an address.
    const target = who.trim().replace(/^@/, '');
    if (!target) {
      setError('Enter a username or an email address');
      return inputRef.current?.focus();
    }

    setSending(true);
    setError(null);
    const result = await apiRequest<{ email: EmailOutcome }>(
      'POST',
      `/api/repo/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/members`,
      { ...(target.includes('@') ? { email: target } : { username: target }), role }
    );
    setSending(false);
    if (result.ok) {
      setInvited({ who: target, email: result.data.email });
      setWho('');
      setRole('read'); // so that the next person isn't made an admin by accident
      router.refresh();
    } else {
      setError(result.error);
    }
    inputRef.current?.focus();
  };

  const needsLink = invited?.email === 'failed' || invited?.email === 'not_configured';

  return (
    <Section id="invite" title="Invite someone" description="They get access once they accept.">
      <form onSubmit={submit} noValidate className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="invite-who">Username or email</Label>
            <Input
              id="invite-who"
              ref={inputRef}
              value={who}
              onChange={(e) => {
                setWho(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!!error}
              aria-describedby="invite-error"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="invite-role">Role</Label>
            <select
              id="invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as MemberRole)}
              aria-describedby="invite-role-help"
              className={`${selectStyles} block w-full sm:w-28`}
            >
              {ROLES.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" disabled={sending}>
            {sending ? 'Inviting...' : 'Invite'}
          </Button>
        </div>
        <p id="invite-role-help" className="text-xs text-muted-foreground">
          {ROLES.map(({ label, help }) => `${label}: ${help.toLowerCase()}.`).join(' ')}
        </p>
        <ErrorMessage id="invite-error">{error}</ErrorMessage>
        <div role="status" className="space-y-1 text-sm">
          {invited && <p className="break-words">{OUTCOMES[invited.email](invited.who)}</p>}
          {needsLink && <p className="select-all break-all font-mono text-xs">{`${location.origin}/invites/${projectId}`}</p>}
        </div>
      </form>
    </Section>
  );
}
