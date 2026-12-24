// Sends the invitation email through Resend. Never throws: an invitation is valid
// whether or not the email about it could be sent.
import 'server-only';

import { Resend } from 'resend';
import { InviteUserEmail } from './invite-user';

export type EmailResult = 'sent' | 'failed' | 'not_configured';

export interface InviteEmail {
  /** An address that invite_member has accepted, so it is a single plain one. */
  to: string;
  projectId: string;
  inviter: string | null;
  owner: string | null;
  project: string | null;
}

const TIMEOUT_MS = 10_000;

// Current name rules. Older rows can hold anything, line breaks included, and are left out.
const username = (name: string | null) => (name && /^[a-z0-9_-]{3,20}$/.test(name) ? name : null);
const projectName = (name: string | null) => (name && /^[A-Za-z0-9._-]{1,100}$/.test(name) ? name : null);

/**
 * This site's address. Only from the configuration: the request's Host header is chosen by
 * whoever sends the request, and would decide where the link in the email leads.
 */
export function siteOrigin(): string | null {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

export function inviteMessage(origin: string, { projectId, ...names }: Omit<InviteEmail, 'to'>) {
  const inviter = username(names.inviter);
  const owner = username(names.owner);
  const name = projectName(names.project);
  const project = owner && name ? `${owner}/${name}` : null;
  const inviteLink = `${origin}/invites/${encodeURIComponent(projectId)}`;
  return {
    subject: `${inviter ?? 'Someone'} invited you to ${project ?? 'a project'}`,
    react: InviteUserEmail({ inviter, project, inviteLink }),
    // Mail apps make links out of plain text, so a name with a dot is left out here.
    text: [
      `${inviter ?? 'Someone'} invited you to ${project && !project.includes('.') ? project : 'a project'} on Colab Editor.`,
      `View the invitation: ${inviteLink}`,
      "Sign in or sign up with the address this email was sent to. If you weren't expecting it, you can ignore it.",
    ].join('\n\n'),
  };
}

export async function sendInviteEmail({ to, ...invite }: InviteEmail): Promise<EmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.INVITE_FROM_EMAIL;
  const origin = siteOrigin();
  if (!apiKey || !from || !origin) return 'not_configured';

  let timer: NodeJS.Timeout | undefined;
  try {
    const { error } = await Promise.race([
      new Resend(apiKey).emails.send({ from, to: [to], ...inviteMessage(origin, invite) }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
      }),
    ]);
    if (!error) return 'sent';
    // The message can repeat the address, which doesn't belong in the logs.
    console.error('Resend refused an invitation email:', error.name);
  } catch (error) {
    console.error('Could not send an invitation email:', error instanceof Error ? error.name : 'unknown error');
  } finally {
    clearTimeout(timer);
  }
  return 'failed';
}
