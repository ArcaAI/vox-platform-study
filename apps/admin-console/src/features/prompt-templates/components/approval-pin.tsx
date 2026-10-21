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

import { Badge } from '@arcaai/ui/components/shadcn/badge';
import type { PromptTemplate, PromptTemplateStatus } from '../api/types';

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
export function ApprovalPin({ template }: { template: Pick<PromptTemplate, 'approvedVersionNumber' | 'currentVersionNumber' | 'status'> }) {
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
    // TASK-1080 F37 — the explanation is real (screen-reader) text, not only a hover `title`; the title stays for pointer users.
    <Badge variant={drifted ? 'destructive' : 'secondary'} className="font-mono text-xs" title={explanation}>
      serving v{pinned}
      {drifted ? ` · editing v${template.currentVersionNumber}` : ''}
      <span className="sr-only">. {explanation}</span>
    </Badge>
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
