'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/apiClient';
import { usernameAvailabilityError, usernameFormatError } from './username';

export type UsernameCheck =
  | { status: 'idle' | 'checking' | 'available' | 'unknown' }
  | { status: 'error'; message: string };

/**
 * Checks a normalized username while it is typed. "unknown" means the lookup failed;
 * saving may still work. `reject` shows an error the server gave for the current name.
 */
export function useUsernameCheck(name: string) {
  const [check, setCheck] = useState<UsernameCheck>({ status: 'idle' });

  useEffect(() => {
    if (!name) {
      setCheck({ status: 'idle' });
      return;
    }
    const formatError = usernameFormatError(name);
    if (formatError) {
      setCheck({ status: 'error', message: formatError });
      return;
    }

    setCheck({ status: 'checking' });
    let cancelled = false; // ignore answers for a name that has since changed
    const timeoutId = setTimeout(async () => {
      const error = await usernameAvailabilityError(supabase, name).catch(() => undefined);
      if (cancelled) return;
      if (error) setCheck({ status: 'error', message: error });
      else setCheck({ status: error === null ? 'available' : 'unknown' });
    }, 400);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [name]);

  return {
    check,
    reject: (message: string) => setCheck({ status: 'error', message }),
    canSubmit: check.status === 'available' || check.status === 'unknown',
  };
}
