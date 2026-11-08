import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';

/** Shown while the session decides which view a Providers route renders (list-shaped). */
export function ScopeSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-4" aria-hidden data-testid="scope-skeleton">
      <Skeleton className="h-8 w-48 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </div>
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}
