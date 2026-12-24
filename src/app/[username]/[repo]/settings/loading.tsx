import { Skeleton } from '@/components/ui/skeleton';

export default function SettingsLoading() {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Loading settings</span>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-10 w-full max-w-md" />
      <Skeleton className="h-24 w-full max-w-md" />
      <Skeleton className="h-10 w-32" />
    </div>
  );
}
