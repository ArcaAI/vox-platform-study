import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';

/**
 * TASK-1114 — the Agent Studio's route skeleton, shaped like the loaded frame (rule 10): the pinned
 * header (title, version picker, Draft | Live, Run) over the three panes.
 */
export default function AgentStudioLoading() {
  return (
    <div className="flex h-full flex-col gap-4 p-4" aria-hidden>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-44" />
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-9 w-24" />
        </div>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[3fr_3fr_4fr] gap-3">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-6 w-32" />
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-full w-full" />
        </div>
      </div>
    </div>
  );
}
