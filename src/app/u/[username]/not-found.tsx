import { UserX } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function UserNotFound() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      <UserX className="h-8 w-8 text-muted-foreground" aria-hidden />
      <h1 className="mt-4 text-xl font-semibold">User not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Nobody has this username. Check the spelling, or ask for a new link.
      </p>
      <Button variant="outline" className="mt-6" asChild>
        <Link href="/">Go to the start page</Link>
      </Button>
    </div>
  );
}
