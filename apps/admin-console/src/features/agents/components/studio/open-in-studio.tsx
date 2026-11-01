'use client';

/**
 * TASK-1114 OD-1 — the drawer's *Test run* tab: one link to the full-page Agent Studio, where the
 * configuration, the test and the Run Inspector sit side by side.
 */
import Link from 'next/link';
import { IconExternalLink, IconPlayerPlay } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { EmptyState } from '@/shared/state/empty-state';

/** The studio route of one lineage (addressed by slug, like the drawer). */
export function agentStudioHref(slug: string): string {
  return `/agents/${encodeURIComponent(slug)}/studio`;
}

export function OpenInStudio({ slug, hasDraft, hasActive }: { slug: string; hasDraft: boolean; hasActive: boolean }) {
  if (!hasDraft && !hasActive) {
    return (
      <EmptyState
        icon={IconPlayerPlay}
        title="Nothing to test yet"
        description="Open a draft to test it before publishing, or make a published version live (Versions → Activate)."
      />
    );
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-muted-foreground text-sm">
        Test {hasDraft ? 'the open draft' : 'the live version'}
        {hasDraft && hasActive ? ' or the live version' : ''} in the Agent Studio: edit, run and inspect every model call side by side.
      </p>
      <Button asChild>
        <Link href={agentStudioHref(slug)}>
          <IconExternalLink aria-hidden className="size-4" />
          Open in Studio
        </Link>
      </Button>
    </div>
  );
}
