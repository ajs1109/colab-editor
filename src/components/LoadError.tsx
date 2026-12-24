'use client';

import { TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { startTransition, useEffect } from 'react';
import { Button } from '@/components/ui/button';

/** What an error.tsx shows when a page could not be loaded. */
export default function LoadError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  useEffect(() => console.error(error), [error]);

  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      <TriangleAlert className="h-8 w-8 text-muted-foreground" aria-hidden />
      <h1 className="mt-4 text-xl font-semibold">This page could not be loaded</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Something went wrong on our side. Please try again in a moment.
      </p>
      <Button
        className="mt-6"
        onClick={() =>
          // Reset alone would show the same failed answer again.
          startTransition(() => {
            router.refresh();
            reset();
          })
        }
      >
        Try again
      </Button>
    </div>
  );
}
