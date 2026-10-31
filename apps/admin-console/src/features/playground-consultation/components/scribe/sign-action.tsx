'use client';

/**
 * TASK-1109 board 50.1 — the ONE sign control, rendered in the frame's action slot. Moved out of the
 * case-note column so the screen carries exactly one trigger per action.
 *
 * Label: "Resolve & sign (n)" while there are open items to settle at signing (the outstanding
 * guardrail warnings, plus an inbound hold that may be resolved in the same action); "Sign & save"
 * otherwise; "Signed" once approved. The flows are unchanged from TASK-1050: an inbound hold opens
 * the resolve-and-sign step (OD-24), outstanding warnings open one acknowledge-and-sign confirm
 * (§9.8.3), and a harness safety flag needs the explicit override first.
 */
import { useState } from 'react';
import { IconCheck } from '@tabler/icons-react';
import type { GuardrailHoldResolution, HoldResolution } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GuardrailWarningDialog } from '@/shared/guardrail/guardrail-warning-dialog';
import type { GuardrailNotice } from '@/shared/guardrail/notice';
import { ResolveAndSignDialog } from './resolve-and-sign-dialog';

export interface SignActionProps {
  /** A persisted draft exists — the only thing that can be signed. */
  hasNote: boolean;
  /** The clinician is mid-edit: save or cancel first. */
  isEditing: boolean;
  /** The harness assurance envelope flagged the note; signing needs the override. */
  safetyFlag: boolean;
  onApprove: (options: { overrideSafetyFlag: boolean; acknowledgeGuardrailNotices?: boolean; resolveHold?: GuardrailHoldResolution }) => void;
  approvePending: boolean;
  approved: boolean;
  /** TASK-1050 — the open guardrail warnings signing will acknowledge. */
  approveWarnings?: readonly GuardrailNotice[];
  /** TASK-1050 OD-24 — an inbound hold that may be resolved and signed in one action. */
  approveHold?: { notice: GuardrailNotice; resolutions: readonly HoldResolution[] } | null;
  /** TASK-1050 — why signing is unavailable right now (a guardrail hold); shown beside the button. */
  approveDisabledReason?: string | null;
}

export function SignAction({
  hasNote,
  isEditing,
  safetyFlag,
  onApprove,
  approvePending,
  approved,
  approveWarnings = [],
  approveHold = null,
  approveDisabledReason = null,
}: SignActionProps) {
  const [overrideSafety, setOverrideSafety] = useState(false);
  const [confirmSignOpen, setConfirmSignOpen] = useState(false);
  const [resolveSignOpen, setResolveSignOpen] = useState(false);

  const canResolveHold = !!approveHold && approveHold.resolutions.length > 0;
  const openItems = approveWarnings.length + (canResolveHold ? 1 : 0);
  const label = approved ? 'Signed' : openItems > 0 ? `Resolve & sign (${openItems})` : 'Sign & save';

  function handleSign() {
    if (canResolveHold) {
      setResolveSignOpen(true);
      return;
    }
    if (approveWarnings.length > 0) {
      setConfirmSignOpen(true);
      return;
    }
    onApprove({ overrideSafetyFlag: overrideSafety });
  }

  return (
    <div className="flex flex-wrap items-center gap-3" data-slot="scribe-sign-action">
      {safetyFlag && hasNote && !approved ? (
        <label className="text-destructive flex items-center gap-1.5 text-xs font-medium">
          <Checkbox checked={overrideSafety} onCheckedChange={(checked) => setOverrideSafety(checked === true)} aria-label="Override safety flag" />
          Override safety flag
        </label>
      ) : null}
      {approveDisabledReason && !approved ? <span className="text-muted-foreground text-xs">{approveDisabledReason}</span> : null}
      <Button
        size="sm"
        onClick={handleSign}
        disabled={!hasNote || approvePending || approved || isEditing || !!approveDisabledReason || (safetyFlag && !overrideSafety)}
      >
        {approvePending ? <Spinner aria-hidden /> : <IconCheck aria-hidden />}
        {label}
      </Button>
      {approveHold ? (
        <ResolveAndSignDialog
          open={resolveSignOpen}
          onOpenChange={setResolveSignOpen}
          hold={approveHold.notice}
          resolutions={approveHold.resolutions}
          warnings={approveWarnings}
          onResolveAndSign={(resolution) => {
            setResolveSignOpen(false);
            onApprove({
              overrideSafetyFlag: overrideSafety,
              acknowledgeGuardrailNotices: true,
              resolveHold: { noticeId: approveHold.notice.noticeId, resolution },
            });
          }}
        />
      ) : null}
      <GuardrailWarningDialog
        open={confirmSignOpen}
        onOpenChange={setConfirmSignOpen}
        notices={approveWarnings}
        title="Sign with safety warnings?"
        description="Signing acknowledges these warnings on your behalf and records it on the approval. Review the note first if you have not."
        actionLabel="Acknowledge and sign"
        cancelLabel="Back to the note"
        onAcknowledge={() => {
          setConfirmSignOpen(false);
          onApprove({ overrideSafetyFlag: overrideSafety, acknowledgeGuardrailNotices: true });
        }}
      />
    </div>
  );
}
