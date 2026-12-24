'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui/button';

export default function SettingsError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => console.error(error), [error]);

  return (
    <div role="alert" className="mx-auto max-w-md space-y-4 px-4 py-16 text-center">
      <h1 className="text-lg font-semibold">This page could not be loaded</h1>
      <p className="text-sm text-muted-foreground">Something went wrong on our side. Nothing was changed.</p>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
