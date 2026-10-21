import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';

/**
 * TASK-1080 F35 — the route had no `loading.tsx`, so `/prompt-templates` showed the previous screen
 * until the client bundle and the first read resolved. Mirrors the loaded frame: pinned header
 * (title + actions), the tab strip, the grid's header row and rows, and the status footer
 * (rule 10 — a skeleton shaped like the content it replaces, never a spinner).
 */
export default function PromptTemplatesLoading() {
  return (
    <div className="flex h-full flex-col gap-4 p-4" aria-hidden>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-72" />
        </div>
        <Skeleton className="h-9 w-28" />
      </div>
      <div className="flex gap-4">
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-24" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <Skeleton className="h-9 w-full" />
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-12 w-full" />
        ))}
      </div>
      <Skeleton className="h-6 w-full" />
    </div>
  );
}
