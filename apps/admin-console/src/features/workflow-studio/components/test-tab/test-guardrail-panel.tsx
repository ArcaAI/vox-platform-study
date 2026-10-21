'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import type { HoldResolution } from '@arcaai/types';
import { Button } from '@arcaai/ui';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import type { RunView } from '@/shared/sandbox/api/run-fold';
import { RunGuardrailSummary } from '@/shared/sandbox/components/run-guardrail-summary';
import { useResumeRunGuardrailHold } from '../../api/run-actions';
import { Panel } from './panel';

/** True once the run screened, raised a notice or paused on a guardrail hold. */
export function hasGuardrailActivity(view: RunView): boolean {
  if (view.paused || (view.guardrailNotices?.length ?? 0) > 0) return true;
  return view.nodeOrder.some((id) => (view.nodes[id]?.guardrails.length ?? 0) > 0);
}

function resumeProblem(cause: unknown): string {
  if (cause instanceof GatewayError) {
    if (cause.status === 409) return `The hold could not be resumed this way: ${cause.message}`;
    if (cause.status === 412) return 'The test consultation changed meanwhile — try again.';
    if (cause.status === 403) return 'You are not allowed to resume this hold.';
    if (cause.status === 404) return 'The hold is gone — it was already resolved, or the run ended.';
    return cause.message;
  }
  return cause instanceof Error ? cause.message : 'The hold could not be resumed.';
}

/**
 * TASK-1080 F-01 — a run paused on a guardrail hold resumes through its CONSULTATION
 * (`POST consultations/:id/guardrail-hold/resume`). A test run that has no consultation (no
 * recording, no consultation read) cannot be resumed from here; the panel says so rather than
 * offering a button that would fail.
 */
function HoldResume({ view }: { view: RunView }) {
  const paused = view.paused;
  if (!paused || view.status !== 'RUNNING') return null;
  const consultationId = view.consultation.consultationId;
  if (!consultationId) {
    return (
      <p className="text-muted-foreground text-sm">
        This run has no test consultation, so the hold cannot be resumed from here. Stop the run, adjust the input, and run it again.
      </p>
    );
  }
  return <HoldResumeActions consultationId={consultationId} noticeId={paused.noticeId} />;
}

function HoldResumeActions({ consultationId, noticeId }: { consultationId: string; noticeId: string }) {
  const resume = useResumeRunGuardrailHold();
  const [confirmOverride, setConfirmOverride] = useState(false);

  async function send(resolution: HoldResolution) {
    try {
      await resume.mutateAsync({ consultationId, noticeId, resolution });
      setConfirmOverride(false);
      toast.success(resolution === 'acknowledged' ? 'Override recorded — the step re-runs.' : 'Flagged items excluded — the step re-runs.');
    } catch (cause) {
      toast.error(resumeProblem(cause));
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" onClick={() => void send('item_excluded')} disabled={resume.isPending}>
        {resume.isPending ? <Spinner /> : null}
        Exclude flagged items and continue
      </Button>
      <Button type="button" size="sm" variant="outline" onClick={() => setConfirmOverride(true)} disabled={resume.isPending}>
        Override and continue…
      </Button>
      <ConfirmDialog
        open={confirmOverride}
        onOpenChange={setConfirmOverride}
        title="Override the guardrail hold?"
        description="The step proceeds once with the flagged content, and the override is recorded as a safety override. A check whose platform floor is block refuses it."
        confirmLabel="Override and continue"
        destructive
        isPending={resume.isPending}
        onConfirm={() => send('acknowledged')}
      />
    </div>
  );
}

/**
 * TASK-1050 W3b round 2 — the Test tab's Guardrail panel: the shared run-trace guardrail view
 * (`RunGuardrailSummary`) over the same time-travelled fold the rest of the tab reads, so it shows the
 * paused state, the notices and each step's screens (incl. WARN / IGNORE) at the event being viewed.
 * Absent until the run has guardrail activity, so a clean run keeps the tab as it was.
 */
export function TestGuardrailPanel({ view }: { view: RunView }) {
  if (!hasGuardrailActivity(view)) return null;
  return (
    <Panel title="Guardrail">
      <RunGuardrailSummary view={view} />
      <HoldResume view={view} />
    </Panel>
  );
}
