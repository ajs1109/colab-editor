import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
  return (
    <div
      role="status"
      className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-8 sm:px-6 md:flex-row"
    >
      <span className="sr-only">Loading your projects…</span>
      <div className="hidden gap-4 md:flex md:w-60 md:shrink-0 md:flex-col">
        <Skeleton className="h-44 w-44 rounded-full" />
        <Skeleton className="h-6 w-32" />
      </div>
      <div className="min-w-0 flex-1">
        <Skeleton className="mb-4 h-8 w-48" />
        <Skeleton className="h-10 w-64 max-w-full" />
        <Skeleton className="mt-4 h-10 w-full" />
        <div className="mt-4 divide-y rounded-lg border">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="space-y-3 p-5">
              <Skeleton className="h-5 w-48 max-w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
