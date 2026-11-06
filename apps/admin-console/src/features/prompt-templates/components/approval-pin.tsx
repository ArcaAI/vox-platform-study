'use client';

/**
 * Approval status + the version the approval is PINNED to.
 *
 * `PromptResolutionService.resolveGovernedContent` serves the `PromptVersion`
 * snapshot at `approvedVersionNumber` — never the mutable `content` column. So
 * a template can sit at v5 in the editor while clinical flows still run v3, and
 * before this component the console had no way to say so. That gap is exactly
 * how a "fixed" prompt can appear correct in the admin UI and stay wrong in
 * production until the next approval.
 *
 * Deliberately NON-INTERACTIVE (a badge, not a tooltip trigger): these render
 * inside grid cells and inside the governance list's row `<button>`, and a
 * focusable tooltip trigger there would be interactive content nested in a
 * button — invalid HTML, a keyboard trap risk, and it swallows the row's
 * accessible name. The badge text is self-describing instead, with the longer
 * explanation as a `title` for pointer users.
 *
 * `approvedVersionNumber` is optional on the wire (older gateways omit it), so
 * an absent field renders nothing rather than a misleading "never approved".
 */

import { useId, useState, type ReactNode } from 'react';
import { IconInfoCircle, IconShieldX } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { formatDateTime } from '@/shared/format';
import { guardrailCategoryLabel, guardrailCheckLabel } from '@/shared/guardrail';
import type { PromptTemplate, PromptTemplateStatus, ScreeningOverrideInput } from '../api/types';

const STATUS_LABEL: Record<PromptTemplateStatus, string> = {
  DRAFT: 'Draft',
  PUBLISHED: 'Published',
  APPROVED: 'Approved',
};

export function statusVariant(status: PromptTemplateStatus): 'default' | 'secondary' | 'outline' {
  if (status === 'APPROVED') return 'default';
  if (status === 'PUBLISHED') return 'secondary';
  return 'outline';
}

export function TemplateStatusBadge({ status }: { status: PromptTemplateStatus }) {
  return <Badge variant={statusVariant(status)}>{STATUS_LABEL[status] ?? status}</Badge>;
}

/** "serving v3 · editing v5" — or just "serving v3" when the two agree. */
export function ApprovalPin({
  template,
}: {
  template: Pick<PromptTemplate, 'approvedVersionNumber' | 'currentVersionNumber' | 'status' | 'screeningOverride'>;
}) {
  const pinned = template.approvedVersionNumber;
  if (pinned === undefined) return null;

  if (pinned === null) {
    return (
      <Badge
        variant="outline"
        className="font-mono text-xs"
        title="No version is pinned. Clinical resolution skips this template and falls through to the next tier."
      >
        not approved
        <span className="sr-only">. No version is pinned. Clinical resolution skips this template and falls through to the next tier.</span>
      </Badge>
    );
  }

  const drifted = template.currentVersionNumber > pinned;
  const explanation = drifted
    ? `Resolution serves the pinned snapshot v${pinned}. The current content is v${template.currentVersionNumber} and will not run until it is approved again.`
    : `Resolution serves the pinned snapshot v${pinned}, which is also the current content.`;
  return (
    <>
      {/* TASK-1080 F37 — the explanation is real (screen-reader) text, not only a hover `title`; the title stays for pointer users. */}
      <Badge variant={drifted ? 'destructive' : 'secondary'} className="font-mono text-xs" title={explanation}>
        serving v{pinned}
        {drifted ? ` · editing v${template.currentVersionNumber}` : ''}
        <span className="sr-only">. {explanation}</span>
      </Badge>
      {template.screeningOverride ? (
        <Badge variant="destructive" className="text-xs" title={OVERRIDE_EXPLANATION} data-slot="screening-override-badge">
          screening overridden
          <span className="sr-only">. {OVERRIDE_EXPLANATION}</span>
        </Badge>
      ) : null}
    </>
  );
}

const OVERRIDE_EXPLANATION = 'A super administrator approved this version over a medical-scope refusal. The override is recorded in the audit log.';

/** TASK-1131 AC-12 — who overrode the screen on the served version, when, why and over what. */
export function ScreeningOverrideNotice({ template }: { template: Pick<PromptTemplate, 'screeningOverride'> }) {
  const record = template.screeningOverride;
  if (!record) return null;
  return (
    <section data-slot="screening-override-notice" aria-label="Screening override" className="bg-destructive/5 border-destructive/30 flex flex-col gap-1 rounded-lg border p-3 text-sm">
      <p className="font-medium">v{record.versionNumber} was approved over a medical-scope refusal</p>
      <p>{record.reason}</p>
      <p className="text-muted-foreground text-xs">
        Overridden by <span className="font-mono">{record.overriddenBy}</span> on {formatDateTime(record.overriddenAt)}
        {record.windows !== undefined && record.offScopeWindows !== undefined ? ` · ${windowSentence(record.offScopeWindows, record.windows)}` : ''}
      </p>
    </section>
  );
}

/** Plain words for the authoring-time screening codes (TASK-1047), shown beside the check that fired. */
const SCREENING_CODE_LABELS: Record<string, string> = {
  PROMPT_SCREENING_INJECTION: 'Instruction-override attempt',
  PROMPT_SCREENING_UNSAFE: 'Unsafe content',
  PROMPT_CONTAINS_PII: 'Patient identifiers in the prompt text',
  PROMPT_SCREENING_UNAVAILABLE: 'Screening could not run',
};

/** Reported to the author but never a reason for the refusal (`ADVISORY_PROMPT_FINDINGS` on the server). */
const ADVISORY_LABELS: Record<string, string> = {
  PROMPT_INJECTION_ADVISORY: 'Possible instruction override',
  PROMPT_SAFETY_ADVISORY: 'Safety classifier flag',
  PROMPT_QUASI_IDENTIFIER_ADVISORY: 'A date, age or place in the prompt',
};

const MEDICAL_SCOPE_CHECK = 'medical_scope';

type ScreeningFinding = { code: string; reason?: string; check?: string };

export interface ScreeningOutcome {
  unavailable: boolean;
  findings: ScreeningFinding[];
  /** TASK-1131 AC-2 — medical-scope windows judged, and how many were off scope, when the gateway knows. */
  windows?: number;
  offScopeWindows?: number;
}

/**
 * The prompt-screening outcome of a 409 `PROMPT_SCREENING_REFUSED` / 503 `PROMPT_SCREENING_UNAVAILABLE`,
 * the one body approve and an unsaved-edit run both answer with, or `null` for any other error.
 */
export function screeningOutcome(error: unknown): ScreeningOutcome | null {
  if (!(error instanceof GatewayError) || typeof error.details !== 'object' || error.details === null) return null;
  const body = error.details as Record<string, unknown>;
  const refused = error.status === 409 && body.reason === 'PROMPT_SCREENING_REFUSED';
  const unavailable = error.status === 503 && body.code === 'PROMPT_SCREENING_UNAVAILABLE';
  if (!refused && !unavailable) return null;
  const findings = Array.isArray(body.findings)
    ? body.findings.filter((entry): entry is ScreeningFinding => typeof entry === 'object' && entry !== null && typeof (entry as ScreeningFinding).code === 'string')
    : [];
  return {
    unavailable,
    findings,
    ...(typeof body.windows === 'number' ? { windows: body.windows } : {}),
    ...(typeof body.offScopeWindows === 'number' ? { offScopeWindows: body.offScopeWindows } : {}),
  };
}

const blockingFindings = (outcome: ScreeningOutcome) => outcome.findings.filter((finding) => !(finding.code in ADVISORY_LABELS));

function AdvisoryList({ codes }: { codes: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {[...new Set(codes)].map((code) => (
        <li key={code} className="text-sm">
          {ADVISORY_LABELS[code] ?? checkWords(code)}
        </li>
      ))}
    </ul>
  );
}

/** TASK-1131 AC-B1 — advisories never hold an approval, so this is the one place the approver sees them. */
export function ScreeningAdvisoryNote({ advisories }: { advisories: readonly { code: string }[] }) {
  return (
    <div role="status" data-slot="screening-advisories" className="bg-muted/50 flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <IconInfoCircle aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <p className="text-sm font-medium">Approved with a note</p>
      </div>
      <p className="text-muted-foreground text-sm">The safety check raised these but did not hold the approval. They are often false on authored prompts.</p>
      <AdvisoryList codes={advisories.map((advisory) => advisory.code)} />
    </div>
  );
}

/**
 * TASK-1131 — mirrors `isOverridableScreeningRefusal` so the console offers the override only where the
 * server would honour it. Convenience, never the boundary: the server decides again on every request.
 */
export function isOverridableRefusal(outcome: ScreeningOutcome): boolean {
  const blocking = blockingFindings(outcome);
  return !outcome.unavailable && blocking.length > 0 && blocking.every((finding) => finding.code === 'PROMPT_SCREENING_UNSAFE' && finding.check === MEDICAL_SCOPE_CHECK);
}

function checkWords(value: string): string {
  const label = guardrailCheckLabel(value);
  return label === value ? guardrailCategoryLabel(value) : label;
}

function windowSentence(offScope: number, windows: number): string {
  return `${offScope} of ${windows} ${windows === 1 ? 'section' : 'sections'} judged off medical scope`;
}

/**
 * A refused (or unscreenable) prompt, as a persistent block rather than a toast — the author needs to read
 * what tripped the check, fix the text, and try again. Same visual language as the shared guardrail block
 * panel. Blocking findings are listed as the cause; advisories apart, since they did not cause it. `children` are the
 * actions the surface offers.
 */
export function ScreeningRefusalPanel({
  outcome,
  title,
  detail,
  children,
}: {
  outcome: ScreeningOutcome;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  const blocking = blockingFindings(outcome).filter((finding) => finding.code !== 'PROMPT_SCREENING_UNAVAILABLE');
  const advisories = outcome.findings.map((finding) => finding.code).filter((code) => code in ADVISORY_LABELS);
  return (
    <div role="alert" data-slot="screening-refusal" className="bg-destructive/5 border-destructive/30 flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <IconShieldX aria-hidden className="text-destructive size-4 shrink-0" />
        <p className="text-destructive text-sm font-medium">{title}</p>
      </div>
      <p className="text-sm">{detail}</p>
      {blocking.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {blocking.map((finding, index) => (
            <li key={`${finding.code}-${index}`} className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="font-medium">{SCREENING_CODE_LABELS[finding.code] ?? checkWords(finding.code)}</span>
              {finding.check || finding.reason ? <span className="text-muted-foreground">· {checkWords(finding.check ?? finding.reason ?? '')}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {outcome.windows !== undefined && outcome.offScopeWindows !== undefined ? (
        <p className="text-muted-foreground text-sm">{windowSentence(outcome.offScopeWindows, outcome.windows)}.</p>
      ) : null}
      {advisories.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-sm">Also noted, but not the reason for this refusal:</p>
          <AdvisoryList codes={advisories} />
        </div>
      ) : null}
      {children ? <div className="flex flex-wrap items-center gap-2 pt-1">{children}</div> : null}
    </div>
  );
}

const OVERRIDE_REASON_MIN_LENGTH = 20;

/**
 * TASK-1131 AC-11 — "Approve anyway". The acknowledgement arms the shared `ConfirmDialog`; the two fields
 * are checked on confirm, so a short reason answers with its own message rather than a dead button. The
 * password lives in this component's state only until the dialog closes.
 */
export function ScreeningOverrideDialog({
  open,
  onOpenChange,
  templateName,
  versionNumber,
  onSubmit,
  isPending,
  errorMessage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateName: string;
  versionNumber: number;
  onSubmit: (override: ScreeningOverrideInput) => void;
  isPending: boolean;
  /** What the server answered: a wrong password, or a refusal that changed since the panel was drawn. */
  errorMessage: string | null;
}) {
  const uid = useId();
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<'reason' | 'password' | null>(null);

  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setReason('');
    setPassword('');
    setProblem(null);
  }

  function confirm() {
    const trimmed = reason.trim();
    if (trimmed.length < OVERRIDE_REASON_MIN_LENGTH) return setProblem('reason');
    if (!password) return setProblem('password');
    setProblem(null);
    onSubmit({ reason: trimmed, password });
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      destructive
      title={`Approve "${templateName}" anyway?`}
      description={`The medical-scope check refused v${versionNumber}. Approving it puts this exact text into clinical use. Any later edit is screened again.`}
      confirmLabel="Approve anyway"
      acknowledgement="I understand this override is recorded: my name, the time, this version, my reason and the refused findings go to the audit log and show on the template."
      isPending={isPending}
      onConfirm={confirm}
      body={
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-reason`}>Reason for the override *</Label>
            <Textarea
              id={`${uid}-reason`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={isPending}
              aria-required
              aria-invalid={problem === 'reason'}
              aria-describedby={`${uid}-reason-help`}
            />
            <p id={`${uid}-reason-help`} className={problem === 'reason' ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
              At least {OVERRIDE_REASON_MIN_LENGTH} characters. Recorded in the audit log.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-password`}>Your password *</Label>
            <Input
              id={`${uid}-password`}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={isPending}
              aria-required
              aria-invalid={problem === 'password'}
              aria-describedby={problem === 'password' ? `${uid}-password-help` : undefined}
            />
            {problem === 'password' ? (
              <p id={`${uid}-password-help`} className="text-destructive text-sm">
                Enter your password to confirm it is you.
              </p>
            ) : null}
          </div>
          {errorMessage ? (
            <p role="alert" className="text-destructive text-sm">
              {errorMessage}
            </p>
          ) : null}
        </div>
      }
    />
  );
}

/**
 * TASK-890 J2-5 — reference-set provenance, mirroring `AgentOwnerBadge`.
 *
 * `GET admin/prompt-templates` answers only rows this tenant OWNS (the SYSTEM
 * library is cloned at provisioning, never read live), so "Platform origin"
 * names where the row's CONTENT came from, not who may edit it. A locked clone
 * is the one exception, and it says so — otherwise a refused edit has no
 * visible cause.
 */
export function TemplateOriginBadge({ template }: { template: Pick<PromptTemplate, 'sourceTemplateId' | 'templateLocked'> }) {
  if (template.sourceTemplateId === undefined) return null;
  if (!template.sourceTemplateId) return <Badge variant="outline">Tenant</Badge>;
  return (
    <Badge variant="secondary" title={`Cloned from the platform reference template ${template.sourceTemplateId}.`}>
      Platform origin
      {template.templateLocked ? ' · locked' : ''}
    </Badge>
  );
}
