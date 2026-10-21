'use client';

/**
 * TASK-1036 OD-21 — the agent flavour of the shared deprecate confirmation.
 *
 * `DeprecateVersionDialog` (`@/shared/versioning`) states what deprecation does to the SLUG's
 * assignments. For an agent there is a second reader it cannot know about: a PUBLISHED workflow
 * pins `agentRef.versionNumber` (W3), and a pinned version keeps running after it is deprecated.
 * That is deliberate — retiring a version must not break a published workflow — but the author
 * should know before retiring something in use.
 *
 * TASK-1080 C1 #15 — `GET admin/agents/:slug/versions/:n/usage` now answers exactly that, so the
 * warning names the count and the workflows; while it loads (or if it fails) the general warning
 * stands rather than a guessed number.
 */
import type { ReactNode } from 'react';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import type { AssignmentSummary } from '@/shared/versioning';
import type { AgentVersionUsage } from '../api';

export interface AgentDeprecateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemLabel: string;
  slug: string;
  versionNumber: number;
  /** Whether the version being retired is the one currently serving. */
  isActive?: boolean;
  assignment?: AssignmentSummary;
  /** TASK-1080 C1 #15 — the published workflows that pin this version (undefined while unknown). */
  usage?: AgentVersionUsage;
  usagePending?: boolean;
  isPending?: boolean;
  onConfirm: () => void | Promise<void>;
}

function pinConsequence(itemLabel: string, versionNumber: number, usage: AgentVersionUsage | undefined, usagePending: boolean): ReactNode {
  if (usagePending) return <Skeleton className="h-4 w-3/4" />;
  if (!usage) {
    return `Any published workflow that pins v${versionNumber} of “${itemLabel}” will keep running v${versionNumber} after it is deprecated. Check Workflow Studio for workflows that use it before you retire it; deprecation only stops new pins and activation.`;
  }
  if (usage.count === 0) return `No published workflow pins v${versionNumber}, so no workflow is affected.`;
  const names = usage.publishedWorkflows.map((workflow) => `${workflow.slug} v${workflow.versionNumber}`).join(', ');
  return `${usage.count} published workflow${usage.count === 1 ? ' pins' : 's pin'} v${versionNumber} (${names}). They keep running v${versionNumber} after it is deprecated; deprecation only stops new pins and activation.`;
}

export function AgentDeprecateDialog({ open, onOpenChange, itemLabel, slug, versionNumber, isActive = false, assignment, usage, usagePending = false, isPending, onConfirm }: AgentDeprecateDialogProps) {
  const departments = assignment?.departmentCount ?? 0;
  const consequences: ReactNode[] = [
    pinConsequence(itemLabel, versionNumber, usage, usagePending),
    ...(isActive
      ? [
          `v${versionNumber} is the active version, so “${itemLabel}” will stop resolving until another version is activated.`,
          ...(departments > 0 ? [`${departments} department assignments name this slug and will resolve to nothing.`] : []),
          ...(assignment?.tenantDefault ? ['This slug is the tenant default, so every department without an assignment of its own loses its fallback.'] : []),
          'Deprecation is not reversible: recover by activating another published version, or by publishing a new one.',
        ]
      : [`v${versionNumber} is not serving traffic, so nothing changes for callers resolving the slug today.`, 'It keeps its history and stays visible here, but it can never be activated again.']),
  ];

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Deprecate v${versionNumber}?`}
      description={`Deprecation retires a published version of ${slug}. The version and its history are kept.`}
      body={
        <ul className="list-disc space-y-1 pl-5">
          {consequences.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      }
      confirmLabel={`Deprecate v${versionNumber}`}
      destructive={isActive}
      typeToConfirm={isActive ? slug : undefined}
      typeToConfirmActionId="agent.deprecate"
      onConfirm={onConfirm}
      isPending={isPending}
    />
  );
}
