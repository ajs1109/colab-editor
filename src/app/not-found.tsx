import { FileQuestion } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export const metadata: Metadata = { title: 'Page not found' };

// Also what a private repository looks like to people without access. Say nothing here that
// depends on whether the address exists.
export default function NotFound() {
  return (
    <main className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      <FileQuestion className="h-8 w-8 text-muted-foreground" aria-hidden />
      <h1 className="mt-4 text-xl font-semibold">This page could not be found.</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        The address may be wrong, or the page may be private. If someone gave you access, make sure you are signed in
        with the right account.
      </p>
      <Button variant="outline" className="mt-6" asChild>
        <Link href="/">Go to the start page</Link>
      </Button>
    </main>
  );
}
