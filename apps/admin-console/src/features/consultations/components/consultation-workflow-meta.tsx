'use client';

/**
 * "Which workflow governed this consultation, and did it work?" — one row in the
 * consultation detail's `<dl>`, from the `governingRun` already on the
 * response. No extra request.
 *
 * Until now these screens never read `GET consultations/:id/workflow` at all, so
 * a governed run that FAILED was invisible here: the consultation looked
 * ordinary while its note had been written without the workflow the tenant
 * configured. That state is the reason this row exists, which is why the failure
 * carries a plain-language sentence AND the gateway's raw reason — the sentence
 * is for the admin reading the screen, the raw reason is what they paste to
 * their integrator.
 *
 * Degradation is a per-run FLAG, never a status: `COMPLETED` + `degraded` reads
 * "Completed with warnings", and `DEGRADED` is not a value this row can render.
 */

import Link from 'next/link';
import { IconArrowRight } from '@tabler/icons-react';
import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import { StatusBadge, type StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import type { GoverningRun } from '../api/types';

const RUN_STATUS_META: Record<GoverningRun['status'], { label: string; role: StatusColorRole }> = {
  RUNNING: { label: 'Running', role: 'primary' },
  COMPLETED: { label: 'Completed', role: 'success' },
  FAILED: { label: 'Failed', role: 'destructive' },
  CANCELED: { label: 'Canceled', role: 'neutral' },
  TIMED_OUT: { label: 'Timed out', role: 'warning' },
};

/**
 * BUG-041 — the failure reason is the run's fixed error code when the harness gave one. Each code
 * gets its own plain sentence; free text predates the codes and came from a context mismatch.
 */
const FAILURE_SENTENCE: Record<string, string> = {
  MODEL_ERROR: 'the model could not write the result (the model service failed or was busy).',
  DOWNSTREAM_UNAVAILABLE: 'a service the workflow depends on was unavailable.',
  OUTPUT_INVALID: "the result didn't match the workflow's declared output.",
  NODE_TIMED_OUT: 'a step ran out of time.',
  RUN_TIMED_OUT: 'the workflow ran out of time.',
  GUARDRAIL_BLOCKED: 'a safety check blocked it.',
  RUN_START_FAILED: 'the workflow could not be started.',
};

function failureSentence(reason: string | null): string {
  if (reason && /^[A-Z][A-Z0-9_]{1,63}$/.test(reason)) return FAILURE_SENTENCE[reason] ?? 'the workflow did not finish.';
  return "the context didn't match what the workflow accepts.";
}

function chipFor(run: GoverningRun, awaitingReview: boolean, noteReady: boolean): { label: string; role: StatusColorRole } {
  // A run parked at the clinician review gate is RUNNING by status; beside an "Awaiting review"
  // consultation a bare "Running" reads as a contradiction, so say what it is waiting for.
  // TASK-1068 — the run's own `waitingOn` first; the processing inference is the fallback for a
  // gateway that predates the field.
  if (run.status === 'RUNNING' && run.waitingOn === 'GUARDRAIL_HOLD') return { label: 'Held by safety check', role: 'warning' };
  if (run.status === 'RUNNING' && run.waitingOn === 'HUMAN_REVIEW') return { label: 'Awaiting review gate', role: 'warning' };
  if (run.status === 'RUNNING' && run.waitingOn === undefined && awaitingReview) return { label: 'Awaiting review gate', role: 'warning' };
  // TASK-1080 D12 — the note is ready but the run is still parked (the doctor-review node): same
  // warning semantics as the review gate, in the words a clinician uses.
  if (run.status === 'RUNNING' && noteReady) return { label: 'Waiting on review', role: 'warning' };
  if (run.status === 'COMPLETED' && run.degraded) return { label: 'Completed with warnings', role: 'warning' };
  return RUN_STATUS_META[run.status] ?? { label: run.status, role: 'neutral' as StatusColorRole };
}

export function ConsultationWorkflowMeta({
  run,
  awaitingReview = false,
  noteReady = false,
}: {
  run: GoverningRun | null | undefined;
  awaitingReview?: boolean;
  /** The consultation's note is ready (`isNoteReady`): `STOPPED` + `processing` `IDLE` + `NOTE_READY`. */
  noteReady?: boolean;
}) {
  // TASK-1080 F-05: `/workflow-runs/*` is no longer behind the Workflow & Harness gate, so the run
  // is always linkable (TASK-1059 C-05 had to hide the link while the route could 404).
  return (
    <div className="col-span-2 flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">Workflow</dt>
      <dd className="text-sm break-all">
        {!run ? (
          <span className="text-muted-foreground">Not governed by a workflow</span>
        ) : (
          <span className="flex flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{run.workflowDefinitionSlug}</span>
              {(() => {
                const chip = chipFor(run, awaitingReview, noteReady);
                return <StatusBadge label={chip.label} colorRole={chip.role} icon={<StatusDot colorRole={chip.role} size="sm" />} />;
              })()}
              <Link
                href={`/workflow-runs/${encodeURIComponent(run.workflowRunId)}`}
                className="inline-flex items-center gap-1 underline underline-offset-4"
              >
                View run
                <IconArrowRight aria-hidden className="size-3" />
              </Link>
            </span>
            {run.status === 'FAILED' ? (
              <>
                <span className="text-muted-foreground text-xs">
                  {`This consultation ran without its workflow. Reason: ${failureSentence(run.failureReason)}`}
                </span>
                {run.failureReason ? <span className="text-muted-foreground font-mono text-xs">{run.failureReason}</span> : null}
              </>
            ) : null}
          </span>
        )}
      </dd>
    </div>
  );
}
