'use client';

/**
 * TASK-1080 C1 #6 — WHICH version a test run exercises, chosen out loud.
 *
 * The tab used to pick for the author: an open draft silently hid the live version, so an admin
 * could not try what callers are getting while a draft was open. There are exactly two things a
 * test can run, because there are exactly two routes:
 *
 *  - the open DRAFT — `admin/agents/:id/test` (dry run by default; nothing is published), and
 *  - the LIVE version — the business plane, which resolves the slug's ACTIVE version only.
 *
 * A published version that is not live is reachable by neither (the draft bench refuses a published
 * row with 409, and `/agents/{slug}` never serves it), so when the author is looking at one it is
 * listed, disabled, with the reason and the way out (activate it).
 */
import { useId, useState } from 'react';
import { IconPlayerPlay } from '@tabler/icons-react';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { EmptyState } from '@/shared/state/empty-state';
import type { Agent, AgentLineage } from '../api';
import { DraftTestPanel } from './draft-test-panel';
import { PublishedTestPanel } from './published-test-panel';

export type TestTarget = 'draft' | 'active';

export interface AgentTestTabProps {
  lineage: AgentLineage;
  /** The open draft row, once loaded (`null` while loading or when none is open). */
  draftAgent: Agent | null;
  /** The ACTIVE version row, once loaded. */
  activeAgent: Agent | null;
  /** The version the drawer is inspecting — offered (disabled) when it is published but not live. */
  inspectedAgent: Agent | null;
}

export function AgentTestTab({ lineage, draftAgent, activeAgent, inspectedAgent }: AgentTestTabProps) {
  const id = useId();
  const hasDraft = !!lineage.draft;
  const hasActive = !!lineage.active;
  const [chosen, setChosen] = useState<TestTarget | null>(null);
  const target: TestTarget | null = chosen ?? (hasDraft ? 'draft' : hasActive ? 'active' : null);
  const inactivePublished = inspectedAgent && inspectedAgent.status === 'PUBLISHED' && !inspectedAgent.isActive ? inspectedAgent : null;

  if (!hasDraft && !hasActive) {
    return (
      <EmptyState
        icon={IconPlayerPlay}
        title="Nothing to test yet"
        description={
          inactivePublished
            ? `v${inactivePublished.versionNumber} is published but not live. Activate it (Versions → Activate) to test it here, or open a new draft.`
            : 'Open a draft to test it before publishing, or make a published version live (Versions → Activate).'
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Test which version</legend>
        <RadioGroup value={target ?? ''} onValueChange={(next) => setChosen(next as TestTarget)} className="flex flex-col gap-2">
          {hasDraft ? (
            <div className="flex items-start gap-2">
              <RadioGroupItem value="draft" id={`${id}-draft`} aria-describedby={`${id}-draft-desc`} className="mt-0.5" />
              <div className="flex flex-col">
                <Label htmlFor={`${id}-draft`}>Draft v{lineage.draft?.versionNumber}</Label>
                <span id={`${id}-draft-desc`} className="text-muted-foreground text-xs">
                  Your unpublished changes, as saved. A dry run assembles the prompt without generating anything.
                </span>
              </div>
            </div>
          ) : null}
          {hasActive ? (
            <div className="flex items-start gap-2">
              <RadioGroupItem value="active" id={`${id}-active`} aria-describedby={`${id}-active-desc`} className="mt-0.5" />
              <div className="flex flex-col">
                <Label htmlFor={`${id}-active`}>Live v{lineage.active?.versionNumber}</Label>
                <span id={`${id}-active-desc`} className="text-muted-foreground text-xs">
                  What every caller of {lineage.slug} gets today. A real, billed call.
                </span>
              </div>
            </div>
          ) : null}
          {inactivePublished ? (
            <div className="flex items-start gap-2">
              <RadioGroupItem value="inactive" id={`${id}-inactive`} disabled aria-describedby={`${id}-inactive-desc`} className="mt-0.5" />
              <div className="flex flex-col">
                <Label htmlFor={`${id}-inactive`} className="text-muted-foreground">
                  v{inactivePublished.versionNumber} (published, not live)
                </Label>
                <span id={`${id}-inactive-desc`} className="text-muted-foreground text-xs">
                  Only the live version can be called. Activate v{inactivePublished.versionNumber} from the Versions tab to test it.
                </span>
              </div>
            </div>
          ) : null}
        </RadioGroup>
      </fieldset>

      {target === 'draft' ? (
        draftAgent && (draftAgent.status === 'DRAFT' || draftAgent.status === 'VALIDATED') ? (
          <DraftTestPanel agent={draftAgent} />
        ) : (
          <Skeleton className="h-32 w-full" />
        )
      ) : target === 'active' ? (
        activeAgent ? (
          <PublishedTestPanel agent={activeAgent} />
        ) : (
          <Skeleton className="h-32 w-full" />
        )
      ) : null}
    </div>
  );
}
