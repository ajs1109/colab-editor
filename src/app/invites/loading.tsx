import { Skeleton } from '@/components/ui/skeleton';

export default function InvitesLoading() {
  return (
    <div role="status" className="mx-auto max-w-3xl space-y-4 px-4 py-8">
      <span className="sr-only">Loading invitations</span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-20 w-full" />
    </div>
  );
}
