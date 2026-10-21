'use client';

import { Card } from '@arcaai/ui/components/shadcn/card';
import { Separator } from '@arcaai/ui/components/shadcn/separator';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { ErrorState } from '@/shared/state/error-state';
import { useVersions } from '../api';
import type { PromptTemplate } from '../api';
import { VersionDiffSection, VersionTimeline } from './version-timeline';

/**
 * Version timeline for the selected template + the server-diff viewer
 * (GET :id/versions/:from/diff/:to). Read-only on the Governance tab — rollback lives in the
 * template drawer; here it documents provenance ahead of the approval. The diff opens on
 * "serving → draft", the change the Approve button below would put into clinical use.
 */
export function VersionsPanel({ template }: { template: PromptTemplate }) {
  const versionsQuery = useVersions(template.id);
  const versions = [...(versionsQuery.data ?? [])].sort((a, b) => b.versionNumber - a.versionNumber);

  return (
    <Card className="gap-4 p-4">
      <h3 className="text-sm leading-none font-medium">Version history</h3>
      {versionsQuery.isPending ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-6 w-full" />
          ))}
        </div>
      ) : versionsQuery.error ? (
        <ErrorState error={versionsQuery.error} onRetry={() => void versionsQuery.refetch()} />
      ) : versions.length === 0 ? (
        <p className="text-muted-foreground text-sm">No versions recorded yet.</p>
      ) : (
        <>
          <VersionTimeline template={template} versions={versions} />
          {versions.length < 2 ? (
            <p className="text-muted-foreground text-xs">Only one version yet — nothing to diff.</p>
          ) : (
            <>
              <Separator />
              <VersionDiffSection template={template} versions={versions} />
            </>
          )}
        </>
      )}
    </Card>
  );
}
