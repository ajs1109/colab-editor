'use client';

import Link from 'next/link';
import LoadError from '@/components/LoadError';
import { Button } from '@/components/ui/button';

export default function RootError(props: React.ComponentProps<typeof LoadError>) {
  return (
    <main className="[&>[role=alert]]:pb-3">
      <LoadError {...props} />
      <p className="text-center">
        <Button variant="link" asChild>
          <Link href="/">Go to the start page</Link>
        </Button>
      </p>
    </main>
  );
}
