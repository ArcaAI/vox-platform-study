'use client';

import { IconAlertTriangle, IconCircleCheck, IconFileUnknown } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { GatewayError } from '@/shared/api';
import { ErrorState } from '@/shared/state/error-state';
import { useNoteCoverageGaps, type CoverageGapCategory, type NoteCoverageGap } from '../../api/coverage-gaps';

const CATEGORY_LABEL: Record<CoverageGapCategory, string> = {
  allergy: 'Allergy',
  medication: 'Medication',
  vital: 'Vitals',
  other: 'Other',
};

/** `number_mismatch` → `number mismatch`. */
function kindLabel(kind: string): string {
  return kind.replace(/_/g, ' ');
}

function GapRow({ gap }: { gap: NoteCoverageGap }) {
  return (
    <li className="flex flex-col gap-1 rounded-md border px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {gap.safetyCritical ? (
          <Badge variant="destructive" className="gap-1">
            <IconAlertTriangle aria-hidden className="size-3" />
            Safety-critical
          </Badge>
        ) : null}
        <Badge variant="outline">{CATEGORY_LABEL[gap.category] ?? gap.category}</Badge>
        <span className="text-muted-foreground">{kindLabel(gap.kind)}</span>
        {gap.sectionTitle ? <span className="text-muted-foreground">{`· ${gap.sectionTitle}`}</span> : null}
        {gap.source ? <span className="text-muted-foreground font-mono">{`· ${gap.source}`}</span> : null}
      </div>
      <p className="text-sm break-words">{gap.detail}</p>
    </li>
  );
}

function SectionSkeleton() {
  return (
    <div role="status" aria-label="Loading review gaps" className="flex flex-col gap-2">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  );
}

function Quiet({ icon: Icon, children }: { icon: typeof IconCircleCheck; children: React.ReactNode }) {
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
      <Icon aria-hidden className="size-4" />
      {children}
    </p>
  );
}

/**
 * "Review gaps" on a note: what the coverage check could not confirm against the sources, so a
 * wrong allergy, dose or vital is not signed past unnoticed. Safety-critical gaps come first (the
 * gateway's order). A note the route does not cover (an edited or signed version, 404) shows nothing.
 */
export function NoteCoverageGapsSection({ consultationId, noteId }: { consultationId: string; noteId: string }) {
  const query = useNoteCoverageGaps(consultationId, noteId);
  if (query.error instanceof GatewayError && query.error.status === 404) return null;

  // Each note's section is its own landmark, so its name says which encounter it belongs to.
  const label = query.data?.encounterSeq ? `Review gaps — encounter ${query.data.encounterSeq}` : 'Review gaps';
  let body: React.ReactNode;
  if (query.isPending) {
    body = <SectionSkeleton />;
  } else if (query.isError) {
    body = <ErrorState title={'Couldn’t load this note’s review gaps'} error={query.error} onRetry={() => void query.refetch()} />;
  } else if (!query.data.available) {
    body = <Quiet icon={IconFileUnknown}>No coverage report was stored for this note.</Quiet>;
  } else if (query.data.gaps.length === 0) {
    body = <Quiet icon={IconCircleCheck}>The coverage check found no gaps.</Quiet>;
  } else {
    const { total, safetyCritical } = query.data.counts;
    body = (
      <>
        <p className="text-muted-foreground text-xs">
          {`${total} ${total === 1 ? 'gap' : 'gaps'}`}
          {safetyCritical > 0 ? <span className="text-destructive font-medium">{` · ${safetyCritical} safety-critical`}</span> : null}
        </p>
        <ul className="flex flex-col gap-2">
          {query.data.gaps.map((gap, index) => (
            <GapRow key={index} gap={gap} />
          ))}
        </ul>
      </>
    );
  }

  return (
    <section aria-label={label} className="mt-3 flex flex-col gap-2 border-t pt-2">
      <p className="text-sm font-semibold">Review gaps</p>
      {body}
    </section>
  );
}
