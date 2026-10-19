import { IconLock, IconSearchOff } from '@tabler/icons-react';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { EmptyState } from '@/shared/state/empty-state';

/** TASK-1079 — loading rows shaped like timeline rows: title line, two preview lines, meta line. */
export function TimelineSkeleton({ rows = 6, label = 'Loading consultation activity' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col divide-y rounded-md border">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex flex-col gap-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-5 w-10 rounded-full" />
            <Skeleton className="ml-auto h-3 w-24" />
          </div>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

/** 403 — consultation history carries decrypted patient data. */
export function RestrictedCard() {
  return (
    <Card role="note" className="mx-auto flex max-w-lg flex-col items-center gap-3 p-10 text-center">
      <IconLock aria-hidden className="text-muted-foreground size-8" />
      <div className="flex flex-col gap-1">
        <p className="font-medium">Restricted</p>
        <p className="text-muted-foreground text-sm">
          Consultation history includes decrypted patient data, so it is limited to platform and tenant administrators. Your account does not have
          access to it.
        </p>
      </div>
    </Card>
  );
}

/** 404 — "not yours or missing" are the same answer (404-over-403). */
export function ConsultationNotFound() {
  return (
    <EmptyState
      icon={IconSearchOff}
      title="Consultation not found"
      description="It does not exist, or it belongs to another tenant. Check the id, or pick a working tenant that owns it."
    />
  );
}
