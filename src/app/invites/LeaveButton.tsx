'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ErrorMessage, focusSection } from '@/app/[username]/[repo]/settings/ui';
import ConfirmDialog from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { apiRequest } from '@/lib/api-request';

export function LeaveButton({ id, owner, project }: { id: string; owner: string; project: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = `${owner}/${project}`;

  const leave = async () => {
    setLeaving(true);
    setError(null);
    const result = await apiRequest(
      'DELETE',
      `/api/repo/${encodeURIComponent(owner)}/${encodeURIComponent(project)}/members/${id}`
    );
    if (!result.ok) {
      setError(result.error);
      setLeaving(false);
      return;
    }
    toast({ title: `You left ${name}` });
    focusSection('joined');
    router.refresh();
  };

  return (
    <div className="space-y-2">
      <Button variant="outline" disabled={leaving} aria-label={`Leave ${name}`} onClick={() => setAsking(true)}>
        {leaving ? 'Leaving...' : 'Leave'}
      </Button>
      <ErrorMessage>{error}</ErrorMessage>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        onConfirm={() => void leave()}
        title="Leave this project?"
        description={`You will lose your access to ${name}. An admin has to invite you again if you want to come back.`}
        confirmText="Leave"
        confirmVariant="destructive"
      />
    </div>
  );
}
