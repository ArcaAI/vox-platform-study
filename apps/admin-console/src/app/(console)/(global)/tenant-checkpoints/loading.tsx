import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';

/** Mirrors the screen: header, then the runs and recovery sections with a table each. */
export default function PlatformCheckpointsLoading() {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      {[4, 3].map((rowCount, section) => (
        <div key={section} className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <Skeleton className="h-6 w-28" />
            <Skeleton className="h-9 w-48" />
          </div>
          <div className="flex flex-col gap-2 rounded-md border p-3">
            {Array.from({ length: rowCount }, (_, index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
