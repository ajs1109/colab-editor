'use client';

import { formatDistanceToNow } from 'date-fns';
import { useSyncExternalStore } from 'react';

const never = () => () => {};

/** False on the server and while hydrating, when the visitor's clock can't be used yet. */
export const useHydrated = () => useSyncExternalStore(never, () => true, () => false);

/** "3 hours ago", with the exact time as a tooltip. A plain UTC date until hydrated. */
export function RelativeTime({ date }: { date: string }) {
  const hydrated = useHydrated();
  const time = new Date(date);
  return (
    <time
      dateTime={date}
      title={hydrated ? time.toLocaleString() : undefined}
      className="whitespace-nowrap"
    >
      {hydrated
        ? formatDistanceToNow(time, { addSuffix: true })
        : time.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })}
    </time>
  );
}
