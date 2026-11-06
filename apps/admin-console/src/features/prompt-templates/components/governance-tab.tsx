'use client';

/**
 * Governance tab — prompt approval, versions and diffs.
 *
 * Folded in from the retired `/prompt-studio` screen.
 * Prompt governance was split across two routes that hit the SAME backend
 * (`admin/prompt-templates`) — `/agents` owned CRUD + versions + diff, while
 * `/prompt-studio` added only the approve write on top of a second copy of the
 * same list. `/agents` is now the single authoritative surface; `/prompt-studio`
 * redirects here for one release.
 *
 * TIER NOTE: `/prompt-studio` sat in tier 10-19 but was `WorkingTenantGate`d
 * and read per-tenant data (a super-admin-only screen over per-tenant
 * data). Moving to `/agents` (tier 30-49) is therefore behaviour-neutral —
 * both require a working tenant, and both gate the tab itself on an
 * elevated session. Approve authority is NOT a console concern: the service
 * raises a SUPER_ADMIN 403 no matter which surface calls it, so hiding the
 * tab is convenience, never the boundary.
 */

import { useEffect, useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { IconCircleCheck, IconFileText, IconFlask, IconPlayerPlay, IconSearch } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { ReasonField } from '@/shared/action-confirmations/reason-field';
import { useActionConfirmation } from '@/shared/action-confirmations/use-action-confirmation';
import { GatewayError } from '@/shared/api';
import { can, usePermissions, useSession } from '@/shared/auth';
import { formatDateTime } from '@/shared/format';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useAgentEvalRuns, useApproveTemplate, useEvalGoldenSets, useRunGoldenSetEval, useTemplate, useTemplates, useVersionDiff } from '../api';
import type { PromptTemplate, PromptTemplateStatus, ScreeningOverrideInput } from '../api';
import type { PermissionRule } from '@/shared/auth';
import {
  ApprovalPin,
  ScreeningOverrideDialog,
  ScreeningOverrideNotice,
  ScreeningAdvisoryNote,
  ScreeningRefusalPanel,
  TemplateStatusBadge,
  isOverridableRefusal,
  screeningOutcome,
} from './approval-pin';
import { SYNTAX_PROBLEM_REASON, hasTemplateSyntaxError } from './template-form-dialog';
import { PromptDiffView } from './version-timeline';
import { VersionsPanel } from './versions-panel';

const PAGE_SIZE = 50;

/** Governance-focused list: filter by approval status, select to inspect. */
function GovernanceList({ selectedId, onSelect }: { selectedId: string | null; onSelect: (id: string) => void }) {
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | PromptTemplateStatus>('');
  // TASK-1080 F20 — the list used to stop silently at 50. "Load more" widens the window.
  const [limit, setLimit] = useState(PAGE_SIZE);

  // Debounced (300ms) draft before it hits the server — house pattern, see
  // departments-screen.tsx:60-70. This search already goes server-side
  // (GET admin/prompt-templates?search=…, applied as a `name` contains match
  // in prompt-management.service.ts) — only the debounce was missing.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchDraft), 300);
    return () => clearTimeout(timer);
  }, [searchDraft]);

  const query = useTemplates({
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(status ? { status } : {}),
    limit,
  });
  const total = query.data?.count ?? 0;
  const shown = query.data?.data.length ?? 0;

  return (
    <Card className="flex min-h-0 flex-col gap-3 p-3 lg:h-full">
      <div className="flex flex-col gap-2">
        <div className="relative">
          <IconSearch aria-hidden className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2" />
          <Input
            aria-label="Search Prompts"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder={'Search Prompts…'}
            className="h-8 pl-8 text-sm"
          />
        </div>
        <NativeSelect
          aria-label="Filter by status"
          value={status}
          onChange={(event) => setStatus(event.target.value as '' | PromptTemplateStatus)}
          className="h-8 text-xs"
        >
          <NativeSelectOption value="">All statuses</NativeSelectOption>
          <NativeSelectOption value="DRAFT">Draft</NativeSelectOption>
          <NativeSelectOption value="PUBLISHED">Published</NativeSelectOption>
          <NativeSelectOption value="APPROVED">Approved</NativeSelectOption>
        </NativeSelect>
      </div>

      {query.isPending ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      ) : query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data.data.length === 0 ? (
        <EmptyState icon={IconFileText} title="No Prompts" description="No prompts match the current filters." />
      ) : (
        <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
          {query.data.data.map((template) => (
            <li key={template.id}>
              <button
                type="button"
                onClick={() => onSelect(template.id)}
                aria-current={template.id === selectedId}
                className="hover:bg-muted aria-[current=true]:bg-muted flex w-full cursor-pointer flex-col items-start gap-1 rounded-md p-2 text-left"
              >
                <span className="truncate text-sm font-medium">{template.name}</span>
                <span className="flex items-center gap-2">
                  <TemplateStatusBadge status={template.status} />
                  <ApprovalPin template={template} />
                  <span className="text-muted-foreground font-mono text-xs">v{template.currentVersionNumber}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {total > shown ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs">
            Showing {shown} of {total}
          </span>
          <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => setLimit((current) => current + PAGE_SIZE)}>
            {query.isFetching ? <Spinner aria-hidden /> : null}
            Load more
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function evalRunStatusVariant(status: string | null): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'COMPLETED') return 'default';
  if (status === 'FAILED') return 'destructive';
  return 'outline';
}

/** How the run was triggered (EvalRun.triggerType) — MANUAL (run-now) | PROMOTION (approve/pin gate) | CI. */
function triggerTypeVariant(triggerType: string | null): 'default' | 'secondary' | 'outline' {
  if (triggerType === 'PROMOTION') return 'default';
  if (triggerType === 'CI') return 'secondary';
  return 'outline';
}

/** Compact `metric: value` badges from the free-form `aggregateScores` JSON. */
function AggregateScoreBadges({ aggregates }: { aggregates: unknown }) {
  if (!aggregates || typeof aggregates !== 'object' || Array.isArray(aggregates)) return null;
  const entries = Object.entries(aggregates as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === 'number');
  if (entries.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {entries.map(([key, value]) => (
        <Badge key={key} variant="outline" className="font-mono text-xs">
          {key}: {Math.round(value * 100) / 100}
        </Badge>
      ))}
    </span>
  );
}

/**
 * Eval gate panel — a golden-set picker, the last runs + scores for the picked
 * set, and a manual run-now. Independent of the promotion gate that runs
 * automatically on Approve; running it here just lets an admin check the gate
 * before approving. Golden-set CRUD and the full eval-runs grid stay on
 * `/harness/observability` (one authoritative editor per resource, rule 13) —
 * this panel only reads + triggers runs.
 *
 * ## What changed here
 *
 * The picker used to default to the golden set attached to a `DepartmentAgent`
 * bound to this template, and it annotated each set with the agents holding it.
 * OD-11 moved that binding onto the WORKFLOW NODE that references the template
 * (`config.evalGate`), so there is no per-template agent list to read and the
 * picker no longer pre-selects. The binding an admin actually edits lives in
 * the Workflow Studio node inspector, and the gate that fires on Approve reads
 * it from there — this panel is, and always was, the manual check.
 */
function EvalPanel({ template: _template }: { template: PromptTemplate }) {
  const goldenSetsQuery = useEvalGoldenSets({ limit: 200 });
  const [picked, setPicked] = useState('');

  const goldenSetId = picked;
  const goldenSets = goldenSetsQuery.data?.items ?? [];

  const runsQuery = useAgentEvalRuns(goldenSetId || null, 5);
  const runEval = useRunGoldenSetEval();

  function handleRun() {
    if (!goldenSetId) return;
    runEval.mutate(goldenSetId, {
      onSuccess: (result) => {
        if (result.passed) toast.success(`Eval passed — run ${result.runId.slice(0, 8)}`);
        else toast.error(`Eval gate failed: ${result.failures[0] ?? 'regression detected'}`);
      },
      onError: (error) => toast.error(error instanceof GatewayError ? error.message : 'Could not run the eval.'),
    });
  }

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Eval gate</h3>
        <p className="text-muted-foreground text-xs">
          Golden-set evaluation for this template. Approving runs this automatically when a workflow node that binds this template carries an enabled
          eval gate &mdash; run it manually here to check first.
        </p>
      </div>

      {goldenSetsQuery.isPending ? (
        <Skeleton className="h-8 w-full" />
      ) : goldenSets.length === 0 ? (
        <EmptyState
          icon={IconFlask}
          title="No golden sets yet"
          description="Create one on the Harness Observability board, then bind it to a workflow node's eval gate in Workflow Studio."
        />
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <NativeSelect
              aria-label="Golden set"
              value={goldenSetId}
              onChange={(event) => setPicked(event.target.value)}
              className="h-8 flex-1 text-sm"
            >
              <NativeSelectOption value="">Select a golden set…</NativeSelectOption>
              {goldenSets.map((set) => (
                <NativeSelectOption key={set.id} value={set.id}>
                  {set.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button type="button" size="sm" onClick={handleRun} disabled={!goldenSetId || runEval.isPending}>
              {runEval.isPending ? <Spinner aria-hidden /> : <IconPlayerPlay aria-hidden />}
              Run now
            </Button>
          </div>
          {goldenSetId ? (
            <p className="text-muted-foreground text-xs">
              Running here does not gate promotion &mdash; the gate that blocks an approval is the one bound on a workflow node.
            </p>
          ) : null}

          {!goldenSetId ? null : runsQuery.isPending ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 2 }, (_, index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          ) : runsQuery.error ? (
            <ErrorState error={runsQuery.error} onRetry={() => void runsQuery.refetch()} />
          ) : (runsQuery.data?.items.length ?? 0) === 0 ? (
            <p className="text-muted-foreground text-sm">No eval runs yet for this golden set.</p>
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Recent eval runs">
              {runsQuery.data?.items.map((run) => (
                <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2">
                  <span className="flex items-center gap-2">
                    <Badge variant={evalRunStatusVariant(run.status)}>{run.status ?? 'UNKNOWN'}</Badge>
                    {run.triggerType ? <Badge variant={triggerTypeVariant(run.triggerType)}>{run.triggerType}</Badge> : null}
                    <span className="text-muted-foreground text-xs">{formatDateTime(run.startedAt ?? run.createdAt)}</span>
                  </span>
                  <AggregateScoreBadges aggregates={run.aggregateScores} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <Link href="/harness/observability" className="text-foreground text-xs underline-offset-4 hover:underline">
        Manage golden sets on the Harness Observability board &rarr;
      </Link>
    </Card>
  );
}

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/**
 * The console half of the server's OD-3 SPLIT gate (`assertCanApprove`): the
 * branch depends on the ROW, not on the caller alone. A SYSTEM/library template
 * is SUPER_ADMIN-only; every tenant-owned row devolves to
 * `manage:PromptTemplate`, which a tenant admin holds for its own tenant.
 *
 * `tenantId` is optional on the wire (older gateways omit it) — treat an absent
 * value as tenant-owned and let the server decide, rather than disabling a
 * button the caller may well be allowed to press.
 */
export function canApproveRow(template: PromptTemplate, elevated: boolean, rules: readonly PermissionRule[] | undefined): boolean {
  if (template.tenantId === SYSTEM_TENANT_ID) return elevated;
  return elevated || can(rules, 'manage', 'PromptTemplate');
}

/**
 * TASK-1080 F09 — what approving would put into clinical use: the diff between the version being
 * served today (the approval pin) and the draft. It sits directly above the Approve button so the
 * admin reads the change before signing it off, and says plainly when nothing is served yet.
 */
function ChangesSinceServed({ template }: { template: PromptTemplate }) {
  const served = template.approvedVersionNumber;
  const draft = template.currentVersionNumber;
  const diffQuery = useVersionDiff(template.id, served ?? null, served !== null && served !== undefined && served !== draft ? draft : null);

  if (served === undefined) return null;
  if (served === null) {
    return (
      <p className="text-muted-foreground text-sm">
        Nothing is served to clinical flows yet &mdash; approving makes v{draft} live for every consultation that resolves this prompt.
      </p>
    );
  }
  if (served === draft) {
    return <p className="text-muted-foreground text-sm">v{served} is both the served and the current version &mdash; there is nothing new to approve.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-sm font-medium">
        Changes since served v{served}
        <span className="text-muted-foreground font-normal"> (approving puts v{draft} into clinical use)</span>
      </h4>
      {diffQuery.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : diffQuery.error ? (
        <ErrorState error={diffQuery.error} onRetry={() => void diffQuery.refetch()} />
      ) : diffQuery.data ? (
        <PromptDiffView diff={diffQuery.data} />
      ) : null}
    </div>
  );
}

/** The approve write itself — OCC via If-Match folded from the detail ETag. */
export function ApprovePanel({
  template,
  etag,
  onReload,
  onApproved,
}: {
  template: PromptTemplate;
  etag: string | null;
  /** Refetches the template (and its ETag) after a version conflict. */
  onReload?: () => void;
  onApproved?: () => void;
}) {
  const uid = useId();
  const approve = useApproveTemplate();
  // TASK-1131 — its own mutation, so the refusal the admin is overriding stays on screen meanwhile.
  const override = useApproveTemplate();
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [reason, setReason] = useState('');
  const session = useSession();
  const permissions = usePermissions();
  const allowed = canApproveRow(template, session.data?.isElevated ?? false, permissions.data);
  const reasonPolicy = useActionConfirmation('promptTemplate.approve');
  // TASK-1094 M12 — what is approved is the saved body; one that does not parse is refused by the
  // server too (400), so the button says why instead of failing after the click.
  const syntaxInvalid = hasTemplateSyntaxError(template.content);
  const screening = screeningOutcome(approve.error);
  const advisories = (override.data ?? approve.data)?.screeningAdvisories ?? [];
  // TASK-1131 — the operator's own super-admin session, not one impersonating somebody else. The server
  // is the boundary (403 for anyone else); this only keeps the offer away from those it would refuse.
  const superAdmin = session.data?.isElevated === true && session.data?.effectiveIsElevated !== false;

  function handleOverride(input: ScreeningOverrideInput) {
    if (!etag) return;
    override.mutate(
      { id: template.id, reason: reason.trim() || input.reason, etag, override: input },
      {
        onSuccess: () => {
          toast.success(`"${template.name}" approved with a recorded override`);
          setOverrideOpen(false);
          setReason('');
          approve.reset();
          onApproved?.();
        },
      },
    );
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!etag) return;
    approve.mutate(
      { id: template.id, reason: reason.trim() || undefined, etag },
      {
        onSuccess: () => {
          toast.success(`"${template.name}" approved for clinical use`);
          setReason('');
          onApproved?.();
        },
        onError: (error) => {
          // OCC conflicts render the inline reload-merge alert instead, and a screening refusal its panel.
          if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) return;
          if (screeningOutcome(error)) return;
          toast.error(error instanceof GatewayError ? error.message : 'Could not approve the template.');
        },
      },
    );
  }

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Governance approval</h3>
        <p className="text-muted-foreground text-sm">
          Approving pins the current version as the one clinical flows run, and records who approved it and why. Until then, clinical flows keep serving the
          previously approved version &mdash; saving or activating a version never changes what they run.
        </p>
        <p className="text-muted-foreground text-xs">
          A tenant-owned prompt can be approved by anyone allowed to manage prompts for this tenant; platform library prompts only by a super administrator.
        </p>
        {allowed ? null : (
          <p className="text-destructive text-xs">
            This is a SYSTEM/library template — only a super administrator can approve it.
          </p>
        )}
      </div>
      <ChangesSinceServed template={template} />
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <ReasonField
            actionId="promptTemplate.approve"
            id={`${uid}-reason`}
            label="Approval reason"
            placeholder={'Why this template is cleared…'}
            value={reason}
            onChange={setReason}
            disabled={approve.isPending}
          />
        </div>
        <OccConflictAlert
          error={approve.error}
          editsKept
          onReload={() => {
            approve.reset();
            onReload?.();
          }}
        />
        {advisories.length > 0 ? <ScreeningAdvisoryNote advisories={advisories} /> : null}
        {screening ? (
          <ScreeningRefusalPanel
            outcome={screening}
            title={screening.unavailable ? 'The safety check could not screen this template' : 'A safety check refused this template'}
            detail={
              screening.unavailable
                ? 'Templates are screened before approval, and the screen is not answering right now. Nothing was approved. Try again shortly.'
                : 'Nothing was approved. Change the prompt text the check names below, then approve again.'
            }
          >
            {superAdmin && isOverridableRefusal(screening) ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setOverrideOpen(true)}>
                Approve anyway
              </Button>
            ) : null}
          </ScreeningRefusalPanel>
        ) : null}
        <div className="flex items-center justify-end gap-3">
          {syntaxInvalid ? <p className="text-destructive text-sm">{SYNTAX_PROBLEM_REASON}</p> : null}
          <Button type="submit" disabled={!allowed || syntaxInvalid || !etag || !reasonPolicy.isSatisfied(reason) || approve.isPending}>
            {approve.isPending ? <Spinner /> : <IconCircleCheck aria-hidden />}
            Approve for clinical use
          </Button>
        </div>
      </form>
      <ScreeningOverrideDialog
        open={overrideOpen}
        onOpenChange={(open) => {
          setOverrideOpen(open);
          if (!open) override.reset();
        }}
        templateName={template.name}
        versionNumber={template.currentVersionNumber}
        onSubmit={handleOverride}
        isPending={override.isPending}
        errorMessage={override.error ? (override.error instanceof GatewayError ? override.error.message : 'Could not approve the template.') : null}
      />
    </Card>
  );
}

/** Right pane: metadata header, version history/diff, then the approval panel. */
function TemplateGovernanceDetail({ id }: { id: string }) {
  const query = useTemplate(id);

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;

  const template = query.data.data;

  return (
    <div className="flex flex-col gap-3">
      <Card className="gap-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{template.name}</h3>
          <span className="flex items-center gap-2">
            <TemplateStatusBadge status={template.status} />
            {/* Which PromptVersion the approval is pinned to — what
                resolution actually serves, not the current content row. */}
            <ApprovalPin template={template} />
          </span>
        </div>
        <p className="text-muted-foreground text-xs">
          <span className="font-mono">row v{template.version}</span>
          {template.updatedAt ? <> &middot; updated {formatDateTime(template.updatedAt)}</> : null}
        </p>
        <ScreeningOverrideNotice template={template} />
      </Card>
      <VersionsPanel template={template} />
      <EvalPanel template={template} />
      <ApprovePanel template={template} etag={query.data.etag} onReload={() => void query.refetch()} />
    </div>
  );
}

/**
 * The tab body. Rendered for anyone holding `manage:PromptTemplate` (the caller
 * owns that check); the per-ROW split gate lives in `ApprovePanel`, and the
 * server is still the authority on who may approve.
 */
export function GovernanceTab() {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">Prompt governance</h2>
        <p className="text-muted-foreground text-sm">
          Version history, field-level diffs and clinical approval for this tenant&apos;s prompts.
        </p>
      </div>
      {/* Two panes side by side from `lg` up, each scrolling on its own (the
          list Card is `lg:h-full`, the detail column below). Stacked below
          `lg` there is only one column, so the GRID is the single scroller and
          the panes scroll with the page — never both, which would nest two
          scroll areas inside one panel (rule 11 §1). */}
      <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:overflow-hidden">
        <GovernanceList selectedId={selectedId} onSelect={setSelectedId} />
        {/* tabIndex + role/aria-label: unselected, this scroll container holds
            only the empty state and has no focusable content of its own, so
            without them a keyboard user cannot scroll it (WCAG 2.1.1) — the
            same fix the DetailDrawer body region carries. */}
        <div className="min-h-0 lg:overflow-y-auto" tabIndex={0} role="region" aria-label="Template governance detail">
          {selectedId ? (
            <TemplateGovernanceDetail id={selectedId} />
          ) : (
            <EmptyState
              icon={IconFileText}
              title="Select a prompt"
              description="Choose a prompt to inspect its versions, diffs and approval state."
            />
          )}
        </div>
      </div>
    </section>
  );
}
