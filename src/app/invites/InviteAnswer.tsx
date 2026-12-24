'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ErrorMessage } from '@/app/[username]/[repo]/settings/ui';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { apiRequest } from '@/lib/api-request';
import { invitesChanged } from './events';

/** Accept and Decline for one invitation of the signed-in user. */
export function InviteAnswer({ projectId, project, leaveTo }: {
  projectId: string;
  project: string;
  /** Where to go after declining. Without it, the current page is refreshed. */
  leaveTo?: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [answering, setAnswering] = useState<'accept' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (accept: boolean) => {
    if (answering) return;
    setAnswering(accept ? 'accept' : 'decline');
    setError(null);
    const result = await apiRequest<{ url: string }>('POST', `/api/invites/${projectId}`, { accept });
    if (!result.ok) {
      setError(result.error);
      setAnswering(null);
      return;
    }
    invitesChanged();
    toast({ title: accept ? `You joined ${project}` : `You declined the invitation to ${project}` });
    // The buttons stay disabled until the next page or list is there.
    if (accept) router.push(result.data.url);
    else if (leaveTo) router.push(leaveTo);
    router.refresh();
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button disabled={answering !== null} aria-label={`Accept the invitation to ${project}`} onClick={() => void answer(true)}>
          {answering === 'accept' ? 'Accepting...' : 'Accept'}
        </Button>
        <Button
          variant="outline"
          disabled={answering !== null}
          aria-label={`Decline the invitation to ${project}`}
          onClick={() => void answer(false)}
        >
          {answering === 'decline' ? 'Declining...' : 'Decline'}
        </Button>
      </div>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}
