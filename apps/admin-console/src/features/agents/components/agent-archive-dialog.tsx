'use client';

/**
 * TASK-1094 M11 (OD-1) — confirm archiving a whole agent lineage.
 *
 * Archive is soft and reversible, and the gateway refuses it (409 `AGENT_IN_USE`) while the slug is
 * assigned or named by a PUBLISHED workflow. The dialog lists what it already knows from the row
 * (the assignment summary) and, after a refusal, exactly what the server named. While a blocker is
 * listed the action reads "Check again": it re-asks the server (the author may have just removed the
 * blocker in another tab), which stays the only authority on whether the slug is in use.
 */
import type { ReactNode } from 'react';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import type { AssignmentSummary } from '@/shared/versioning';
import type { AgentArchiveBlockers } from '../api';

export interface AgentArchiveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  slug: string;
  assignment?: AssignmentSummary;
  /** The server's 409 blockers, or `null` before / without a refusal. */
  blockers: AgentArchiveBlockers | null;
  isPending?: boolean;
  onConfirm: () => void | Promise<void>;
}

function knownBlockers(assignment: AssignmentSummary | undefined, blockers: AgentArchiveBlockers | null): ReactNode[] {
  const items: ReactNode[] = [];
  if (assignment?.tenantDefault) items.push('It is the tenant default for its task. Assign another agent first.');
  const departments = assignment?.departmentCount ?? 0;
  const selectors = assignment?.selectorCount ?? 0;
  if (departments > 0) items.push(`${departments} department assignment(s) name it. Reassign them first.`);
  if (selectors > 0) items.push(`${selectors} tag-selector assignment(s) name it. Remove them first.`);
  if (blockers) {
    if (blockers.assignments.length > 0 && items.length === 0) {
      items.push(
        `${blockers.assignments.length} assignment(s) name it: ${blockers.assignments.map((row) => (row.scopeId ? `${row.scope} ${row.scopeId}` : row.scope)).join(', ')}.`,
      );
    }
    for (const workflow of blockers.workflows) {
      items.push(
        `Published workflow ${workflow.slug} v${workflow.versionNumber} uses it. Remove it from the workflow and publish a new version, or deprecate that workflow version.`,
      );
    }
  }
  return items;
}

export function AgentArchiveDialog({ open, onOpenChange, name, slug, assignment, blockers, isPending = false, onConfirm }: AgentArchiveDialogProps) {
  const items = knownBlockers(assignment, blockers);
  const blocked = items.length > 0;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Archive “${name}”?`}
      description={`Archiving hides every version of ${slug} from the agent list, from assignment and from callers. Restore it from “Show archived” at any time.`}
      body={
        blocked ? (
          <div className="flex flex-col gap-2">
            <p className="text-destructive text-sm font-medium">This agent is still in use and cannot be archived:</p>
            <ul className="list-disc space-y-1 pl-5">
              {items.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">Published versions, drafts and run history are kept.</p>
        )
      }
      confirmLabel={blocked ? 'Check again' : 'Archive agent'}
      destructive={!blocked}
      isPending={isPending}
      onConfirm={onConfirm}
    />
  );
}
