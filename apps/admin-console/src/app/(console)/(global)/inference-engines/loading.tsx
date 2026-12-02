import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';

/** Route-level loading state (rule 10): header placeholder and table rows. */
export default function InferenceEnginesLoading() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      <Skeleton className="h-8 w-52" />
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}
