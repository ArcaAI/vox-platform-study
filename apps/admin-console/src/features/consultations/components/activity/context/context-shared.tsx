'use client';

import type { ReactNode } from 'react';
import type { ActivityItemEntry } from '@arcaai/types';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { useItemVersion } from '../../../api';
import { formatRecordingOffset } from '../activity-format';
import { PlayFromButton } from '../player/play-from-button';

/** A Context section's card: heading, a version badge, actions, then its body. */
export function SectionCard({ title, badge, actions, children }: { title: string; badge?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="bg-card flex flex-col gap-3 rounded-md border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-medium">{title}</h2>
        {badge}
        {actions ? <div className="ml-auto flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function SectionSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="bg-card flex flex-col gap-3 rounded-md border p-4">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

/** A cited moment: plays when it has audio, and is still its time when it does not. */
export function SourceTime({ offsetMs }: { offsetMs: number }) {
  return <PlayFromButton offsetMs={offsetMs} label={`Play source at ${formatRecordingOffset(offsetMs)}`} />;
}

/**
 * An item's current text. The feed leaves `content` out once a page hits its decrypt cap, which means
 * "not loaded" rather than "empty", so only then does this read the version (an audited decrypt).
 */
export function useItemText(consultationId: string, entry: ActivityItemEntry | undefined) {
  const capped = entry !== undefined && !('content' in entry.latestVersion);
  const version = useItemVersion(consultationId, capped ? entry.id : null, capped ? entry.latestVersion.number : null);
  if (!entry) return { text: null, isLoading: false, error: null, refetch: version.refetch };
  if (!capped) return { text: entry.latestVersion.content ?? null, isLoading: false, error: null, refetch: version.refetch };
  return { text: version.data?.content ?? null, isLoading: version.isLoading, error: version.error, refetch: version.refetch };
}
