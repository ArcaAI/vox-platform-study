'use client';

import { useState } from 'react';
import { IconCheck } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader } from '@arcaai/ui/components/shadcn/card';
import { Separator } from '@arcaai/ui/components/shadcn/separator';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { ErrorState } from '@/shared/state/error-state';
import { useActivateVersion, useVersions } from '../api/hooks';
import type { PromptTemplate } from '../api/types';
import { VersionDiffSection, VersionTimeline } from './version-timeline';

/**
 * Frame 32 panel (a): version timeline for the selected template, the unified diff
 * (GET :id/versions/:from/diff/:to) and the confirm-gated version rollback
 * (POST :id/versions/:v/activate).
 *
 * TASK-1080 F19 — Activate is a per-row action, no longer bound to the diff picker's "from" side (a
 * mis-set picker used to activate the wrong version), and its copy says what it is NOT: it creates a
 * new draft and does not approve anything for clinical use.
 */
export function VersionsPanel({ template }: { template: PromptTemplate }) {
  const versionsQuery = useVersions(template.id);
  const activate = useActivateVersion();
  const [activating, setActivating] = useState<number | null>(null);

  const versions = [...(versionsQuery.data ?? [])].sort((a, b) => b.versionNumber - a.versionNumber);

  function handleActivateConfirmed() {
    if (activating === null) return;
    const target = activating;
    activate.mutate(
      { id: template.id, versionNumber: target },
      {
        onSuccess: (updated) => {
          toast.success(`Version ${target} re-applied as v${updated.currentVersionNumber}`);
          setActivating(null);
        },
        onError: (error) => {
          toast.error(error instanceof GatewayError ? error.message : 'Could not activate the version.');
          setActivating(null);
        },
      },
    );
  }

  return (
    <Card className="gap-4 py-4">
      <CardHeader className="px-4">
        <h2 className="text-sm leading-none font-medium">Versions</h2>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-4">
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
            <p className="text-muted-foreground text-xs">
              <span className="text-foreground font-medium">Activate</span> re-applies an older version&apos;s content as a new draft. It does not
              approve it &mdash; clinical flows keep serving the approved version until a new one is approved on the Governance tab.
            </p>
            <VersionTimeline
              template={template}
              versions={versions}
              renderAction={(version) => (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={version.versionNumber === template.currentVersionNumber || activate.isPending}
                  onClick={() => setActivating(version.versionNumber)}
                >
                  <IconCheck aria-hidden />
                  Activate v{version.versionNumber}
                </Button>
              )}
            />
            {versions.length < 2 ? (
              <p className="text-muted-foreground text-xs">Only one version yet — saving a content edit creates v2.</p>
            ) : (
              <>
                <Separator />
                <VersionDiffSection template={template} versions={versions} />
              </>
            )}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={activating !== null}
        onOpenChange={(open) => !open && setActivating(null)}
        title={`Activate version ${activating}?`}
        description={`Re-applies the v${activating} content of "${template.name}" as a new draft version (the history keeps every version). Current draft: v${template.currentVersionNumber}. This does not approve it for clinical use.`}
        confirmLabel={`Activate v${activating}`}
        onConfirm={handleActivateConfirmed}
        isPending={activate.isPending}
      />
    </Card>
  );
}
