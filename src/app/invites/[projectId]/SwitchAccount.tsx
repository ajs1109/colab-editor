'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { withNext } from '@/app/auth/flow';
import { ErrorMessage } from '@/app/[username]/[repo]/settings/ui';
import { Button } from '@/components/ui/button';
import { auth } from '@/utils/auth';

/** Signs out and comes back here after signing in, or signing up, with another account. */
export function SwitchAccount({ path }: { path: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchAccount = async () => {
    setBusy(true);
    setError(null);
    try {
      await auth.signOut();
      router.push(withNext('/login', path));
      router.refresh();
    } catch {
      setError('Could not sign out. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button disabled={busy} onClick={() => void switchAccount()}>
        Use another account
      </Button>
      <ErrorMessage>{error}</ErrorMessage>
    </div>
  );
}
