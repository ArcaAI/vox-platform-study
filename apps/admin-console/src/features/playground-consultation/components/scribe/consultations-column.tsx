'use client';

/**
 * Column 1 of the Consultation Scribe workspace: the
 * clinician's consultation list. Real rows from the SDK's `listConsultations`
 * (working tenant), client-side search, status badges, a New form (patient ID →
 * `session.open`, the SDK's get-or-create), and selection → `session.load`.
 */

import { useMemo, useState, type FormEvent } from 'react';
import { IconInbox, IconPlus, IconSearch, IconX } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { StatusBadge, type StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { personalizationErrorCode, type PersonalizationErrorCode } from '../../api/personalization';
import { normalizeScribeStatus } from '../../api/types';
import { cn } from '@arcaai/ui';
import { EmptyState } from '@/shared/state/empty-state';
import { formatDateTime } from '@/shared/format';

export interface ConsultationListRow {
  id: string;
  patientId: string;
  status: string;
  createdAt?: string;
  /** BUG-009 — the previous visit this one follows; set on a revisit. */
  parentConsultationId?: string | null;
}

const STATUS_META: Record<string, { label: string; role: StatusColorRole }> = {
  OPEN: { label: 'Open', role: 'success' },
  RECORDING: { label: 'Recording', role: 'destructive' },
  PAUSED: { label: 'Paused', role: 'warning' },
  STOPPED: { label: 'Stopped', role: 'neutral' },
  APPROVED: { label: 'Approved', role: 'success' },
  CLOSED_COMPLETE: { label: 'Closed', role: 'neutral' },
  CLOSED_INCOMPLETE: { label: 'Closed (no approval)', role: 'neutral' },
  COMPLETED: { label: 'Completed', role: 'success' },
};

function statusMeta(status: string): { label: string; role: StatusColorRole } {
  const normalized = normalizeScribeStatus(status);
  const key = normalized?.status ?? status.toUpperCase();
  return STATUS_META[key] ?? { label: status, role: 'neutral' };
}

/** Initials chip for a patient id (best-effort — ids are opaque). */
function initials(patientId: string): string {
  return (
    patientId
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 2)
      .toUpperCase() || '–'
  );
}

export interface ConsultationsColumnProps {
  rows: ConsultationListRow[];
  isLoading: boolean;
  error: string | null;
  selectedId: string | null;
  /** Select an existing consultation (loads it into the SDK session). */
  onSelect: (row: ConsultationListRow) => void;
  /**
   * Open (get-or-create) a consultation for a patient id.
   *
   * ONE options object rather than a positional tail: TASK-932 adds three more axes (visit type,
   * the spoken language, the prior record) and a five-argument call whose middle three are all
   * optional strings is a bug waiting for someone to transpose two of them.
   */
  onOpenPatient: (patientId: string, options: OpenConsultationOptions) => Promise<void>;
  activeIsRecording: boolean;
  /**
   * the published consultation workflows this caller may pass as
   * `session.open({ workflowDefinitionSlug })` (SDK `useSelectableConsultationWorkflows`).
   *
   * THREE source states, never collapsed — the SDK keeps them apart for the same reason:
   * `undefined` = the caller did not wire the picker (render nothing), `null` = we could not
   * ask (offline/503/unauthorized), `[]` = the tenant has published none. Telling a clinician
   * their tenant has no workflows because a request blipped is the failure this prevents.
   */
  workflows?: WorkflowSelectionOption[] | null;
  /** Read in flight ⇒ skeleton, never a premature "none". */
  workflowsLoading?: boolean;
  /** Empty ⇒ "use the assigned workflow", i.e. send no slug and let the cascade decide. */
  selectedWorkflowSlug?: string;
  onWorkflowChange?: (slug: string) => void;
  /**
   * Departments the CALLER may scope to — `users/me/departments`, the
   * clinician plane ( / P-4). Empty is a real, explainable state,
   * not a reason to hide the control: see `departmentsLoading` /
   * `departmentsError` below.
   */
  departments?: DepartmentOption[];
  /** Catalog read in flight ⇒ skeleton, never a blank or a premature "none". */
  departmentsLoading?: boolean;
  /** Catalog read failed ⇒ say so; the note still drafts at the tenant tier. */
  departmentsError?: boolean;
  selectedDepartmentId?: string;
  onDepartmentChange?: (id: string) => void;
  /**
   * TASK-932 §3.7 — the BCP-47 tags the spoken-language picker offers (TASK-1001 OD-12: the
   * consultation's SOURCE language; the prop keeps its historical "summary" name).
   *
   * Supplied by the screen from the STT language catalogue rather than hardcoded here, so the
   * console offers what the platform actually transcribes. `undefined` keeps the control off, the
   * same convention `workflows` uses.
   */
  summaryLanguages?: SummaryLanguageOption[];
  selectedSummaryLanguage?: string;
  onSummaryLanguageChange?: (tag: string) => void;
}

/** One offerable spoken language: the tag that is sent, and the name a clinician reads. */
export interface SummaryLanguageOption {
  tag: string;
  label: string;
}

/**
 * TASK-932 §3.7 — everything the New form can declare about a consultation, in one object.
 *
 * `parentConsultationId` is what makes the visit type REAL: the platform's visit type is derived
 * from it (`SummaryService.visitType`, `ConsultationFactory.CreateRevisit`), and the department
 * workflows branch on it (`n_visit`). There is no separate "visit type" field to send — declaring
 * a parent IS declaring a revisit, which is why the control writes one and not the other.
 */
export interface OpenConsultationOptions {
  departmentId?: string;
  workflowDefinitionSlug?: string;
  /** BCP-47; absent = undeclared, which is not English. */
  language?: string;
  /** Present ⇒ this is a REVISIT of that consultation. */
  parentConsultationId?: string;
  /**
   * BUG-069 — several previous visits, newest first (sent instead of `parentConsultationId` when the
   * clinician picks more than one). The gateway makes the newest the parent and carries the others
   * as context for the pre-summary.
   */
  previousConsultationIds?: string[];
  /**
   * The prior record the clinician pasted, submitted as a CASE_NOTE before recording starts so
   * the warm-start pre-summary has something to read. Empty ⇒ nothing is submitted.
   */
  previousCaseNotes?: string;
}

/** Minimal department shape the picker needs. */
export interface DepartmentOption {
  id: string;
  name: string;
  /** BUG-441 — the department code a context schema names the department by. */
  code?: string;
  /** The doctor's default department (TASK-1102 OD-11). */
  isPrimary?: boolean;
}

/**
 * One selectable consultation workflow — the console-side shape of the SDK's
 * `SelectableConsultationWorkflow`. Deliberately structural: the screen passes the SDK objects
 * straight through, and this column stays testable without the SDK.
 */
export interface WorkflowSelectionOption {
  /** The value sent as `workflowDefinitionSlug`. */
  slug: string;
  name: string;
  description?: string | null;
  /** `true` for the slug the TENANT-level assignment names — the sensible preselection. */
  isTenantDefault: boolean;
  /** TASK-1102 (OD-12) — the set this entry belongs to: the department's, or the tenant's. */
  tier?: 'department' | 'tenant';
  /** TASK-1102 — the default of its own set; the department's governs, else the tenant's. */
  isDefault?: boolean;
}

/** Inline wording for the open refusals that belong to a field of the New form (TASK-1102). */
const OPEN_ERROR_MESSAGES: Partial<Record<PersonalizationErrorCode, string>> = {
  DEPARTMENT_NOT_ASSIGNED: 'You are not a member of that department. Pick one of yours.',
  DEPARTMENT_REQUIRED: 'Choose a department to open this consultation.',
  WORKFLOW_NOT_IN_DEPARTMENT: 'That workflow is not available for this department. Pick one from the list, or use the assigned workflow.',
};

/** The default that governs when no workflow is named: the department's set first, else the tenant's. */
function governingDefault(workflows: readonly WorkflowSelectionOption[]): WorkflowSelectionOption | undefined {
  return workflows.find((w) => w.tier === 'department' && w.isDefault) ?? workflows.find((w) => w.tier === 'tenant' && w.isDefault);
}

function WorkflowOption({ workflow }: { workflow: WorkflowSelectionOption }) {
  return (
    <SelectItem value={workflow.slug}>
      {/* One ROW, not a stack: `SelectValue` mirrors this content into the trigger, which is a
          fixed-height `line-clamp-1` flex row — a two-line item would be clipped there. */}
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{workflow.name}</span>
        {/* The default of its OWN set; with nothing picked the cascade (not this marker) decides. */}
        {(workflow.isDefault ?? workflow.isTenantDefault) ? <Badge variant="secondary">Default</Badge> : null}
        <span className="text-muted-foreground truncate font-mono text-xs">{workflow.slug}</span>
      </span>
    </SelectItem>
  );
}

/**
 * Sentinel for "send no slug at all" — the DEFAULT, and the only value that leaves the
 * WorkflowAssignment cascade intact. Sending the tenant default explicitly would silently
 * override a DEPARTMENT assignment, which is a different consultation from the one the tenant
 * configured; `isTenantDefault` is a hint about the tenant tier, never a promise about this
 * consultation.
 */
const ASSIGNED_WORKFLOW = '__assigned__';

/** BUG-069 OD-3 — at most this many previous visits (the gateway's cap, the chain's depth cap). */
const MAX_PREVIOUS_VISITS = 5;

/** One pick keeps the single-parent request; several are sent as `previousConsultationIds` (newest first). */
function previousVisitPayload(ids: readonly string[]): Pick<OpenConsultationOptions, 'parentConsultationId' | 'previousConsultationIds'> {
  if (ids.length === 0) return {};
  return ids.length === 1 ? { parentConsultationId: ids[0] } : { previousConsultationIds: [...ids] };
}

/**
 * Sentinel for "declare no spoken language", the DEFAULT: nothing is sent and the consultation
 * records no source language. It has no bearing on the note's language (TASK-1001 OD-12).
 */
const UNDECLARED_LANGUAGE = '__undeclared__';

/**
 * The department picker's DEGRADED state — a designed state, not a failure.
 *
 * Follows the same idiom as `/playground/dna-writing-style`'s
 * `ImpersonationGatePanel`: name the state, badge it, say plainly what happens
 * instead. `role="status"` because the notice resolves asynchronously — a
 * clinician who never sees the control appear must still be TOLD why.
 */
function DepartmentScopingNotice({ unavailable }: { unavailable: boolean }) {
  return (
    <div role="status" className="border-border bg-muted/40 flex flex-col gap-1.5 rounded-md border p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{unavailable ? 'Department scoping unavailable' : 'No department assignments'}</span>
        <StatusBadge label={unavailable ? 'UNAVAILABLE' : 'NONE'} colorRole={unavailable ? 'warning' : 'neutral'} />
      </div>
      <p className="text-muted-foreground text-xs">
        {unavailable
          ? 'Your department list could not be read. The note still drafts \u2014 it is scoped to the tenant tier instead of a department.'
          : 'You are not assigned to a department. The note still drafts \u2014 it is scoped to the tenant tier. A tenant admin assigns departments.'}
      </p>
    </div>
  );
}

/**
 * The workflow picker's DEGRADED states — designed states, not failures, and the two are NOT
 * the same fact: `unavailable` means the read failed, `none` means the tenant has published no
 * consultation workflow. Both are non-blocking; the consultation still opens and the assignment
 * cascade (department → tenant → platform default) decides which engine governs.
 */
function WorkflowSelectionNotice({ unavailable }: { unavailable: boolean }) {
  return (
    <div role="status" className="border-border bg-muted/40 flex flex-col gap-1.5 rounded-md border p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{unavailable ? 'Workflow selection unavailable' : 'No published workflows'}</span>
        <StatusBadge label={unavailable ? 'UNAVAILABLE' : 'NONE'} colorRole={unavailable ? 'warning' : 'neutral'} />
      </div>
      <p className="text-muted-foreground text-xs">
        {unavailable
          ? 'The workflow list could not be read, so there is nothing to pick. The consultation still opens \u2014 the assigned workflow governs it.'
          : 'This tenant has published no consultation workflow, so there is nothing to pick. The consultation still opens \u2014 the platform default engine governs it.'}
      </p>
    </div>
  );
}

export function ConsultationsColumn({
  rows,
  isLoading,
  error,
  selectedId,
  onSelect,
  onOpenPatient,
  activeIsRecording,
  departments = [],
  departmentsLoading = false,
  departmentsError = false,
  selectedDepartmentId = '',
  onDepartmentChange,
  workflows,
  workflowsLoading = false,
  selectedWorkflowSlug = '',
  onWorkflowChange,
  summaryLanguages,
  selectedSummaryLanguage = '',
  onSummaryLanguageChange,
}: ConsultationsColumnProps) {
  const [query, setQuery] = useState('');
  const [showNewForm, setShowNewForm] = useState(false);
  const [patientId, setPatientId] = useState('');
  const [patientIdError, setPatientIdError] = useState<string | null>(null);
  const [openPending, setOpenPending] = useState(false);
  // TASK-1102 — a refusal of the open that belongs to one field is shown beside it, not only as a toast.
  const [openErrorCode, setOpenErrorCode] = useState<PersonalizationErrorCode | null>(null);
  const [departmentMissing, setDepartmentMissing] = useState(false);
  // TASK-932 §3.7 — the three new axes of the New form. Local state, because none of them
  // survives the open: the consultation carries them from that moment on.
  const [visitType, setVisitType] = useState<'new-visit' | 'revisit'>('new-visit');
  // BUG-069 — the previous visits a revisit names (ids; ordered by the candidate list at submit).
  const [previousVisitIds, setPreviousVisitIds] = useState<string[]>([]);
  const [previousCaseNotes, setPreviousCaseNotes] = useState('');

  function resetNewForm() {
    setPatientId('');
    setPatientIdError(null);
    setVisitType('new-visit');
    setPreviousVisitIds([]);
    setPreviousCaseNotes('');
  }

  // Toggle the New form; closing it discards any half-typed input.
  function toggleNewForm() {
    if (showNewForm) resetNewForm();
    setShowNewForm((previous) => !previous);
  }

  /**
   * TASK-973 RC-2 — client-side filter over the ONE page the SDK loaded
   * (`sdkSession.listConsultations({ limit: 50 })` in
   * `consultation-demo-screen.tsx`), not a server search. This is the
   * documented exception, not an oversight: the gateway's `GET
   * /consultations` list (`ConsultationController#list`) only reads
   * `page`/`limit`/`patientId` off its `PaginatedQuery & { patientId? }`
   * query — `search`/`searchFields`/`filters`/`sort` are accepted by the
   * DTO's shape but never forwarded to `consultationService.listConsultations`,
   * so there is no server search to move this to without an `apps/api`
   * change (out of this lane's scope — flagged as a follow-up). The search
   * box and empty state below say so explicitly rather than silently
   * missing rows beyond the loaded 50.
   */
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(
      (row) => row.patientId.toLowerCase().includes(needle) || row.id.toLowerCase().includes(needle) || row.status.toLowerCase().includes(needle),
    );
  }, [rows, query]);

  /**
   * Patient lookup for the "New" form — there is no dedicated Patient registry in this
   * platform (`patientId` is an opaque string on Consultation), but a doctor's OWN
   * consultation history IS a real, per-clinician patient list. Suggests those ids
   * (deduped, sorted) via a native <datalist> so opening a RETURNING patient no longer
   * depends on retyping their id correctly — while a genuinely new patient can still be
   * typed freehand, since nothing here constrains the field to the suggestion set.
   */
  const patientSuggestions = useMemo(() => Array.from(new Set(rows.map((row) => row.patientId))).sort(), [rows]);

  /**
   * This patient's OWN earlier consultations, newest first — the parent a revisit may name.
   *
   * Read off `rows`, the clinician's already-loaded list, rather than a second request: the list
   * is exactly "consultations this clinician may open", so anything offered here is one the
   * gateway will accept as a parent (`assertCrossAggregateRefsInTenant`). A patient whose history
   * is not in this list has none the caller can see, which is the honest answer.
   */
  const parentCandidates = useMemo(() => {
    const needle = patientId.trim().toLowerCase();
    if (!needle) return [];
    return rows
      .filter((row) => row.patientId.toLowerCase() === needle)
      .slice()
      .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  }, [rows, patientId]);

  /** The picked previous visits, newest first, limited to this patient's candidates. */
  const selectedPrevious = useMemo(() => parentCandidates.filter((row) => previousVisitIds.includes(row.id)), [parentCandidates, previousVisitIds]);

  function togglePreviousVisit(id: string, checked: boolean) {
    setPreviousVisitIds((current) => (checked ? (current.includes(id) ? current : [...current, id]) : current.filter((entry) => entry !== id)));
  }

  async function handleOpenSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = patientId.trim();
    if (!trimmed) {
      setPatientIdError('Patient ID is required.');
      return;
    }
    setPatientIdError(null);
    // TASK-1102 OD-11 — several departments and none chosen (no default to fall back on): the gateway
    // would refuse with DEPARTMENT_REQUIRED, so say it here, before a consultation is attempted.
    if (departments.length > 1 && !selectedDepartmentId) {
      setDepartmentMissing(true);
      return;
    }
    setDepartmentMissing(false);
    setOpenErrorCode(null);
    setOpenPending(true);
    try {
      await onOpenPatient(trimmed, {
        ...(selectedDepartmentId ? { departmentId: selectedDepartmentId } : {}),
        ...(selectedWorkflowSlug ? { workflowDefinitionSlug: selectedWorkflowSlug } : {}),
        ...(selectedSummaryLanguage ? { language: selectedSummaryLanguage } : {}),
        // A revisit is DECLARED by naming its parent; picking "Revisit" without one leaves the
        // consultation a new visit, which is what the platform would have derived anyway. The
        // control says so rather than silently disagreeing with the badge.
        ...(visitType === 'revisit' ? previousVisitPayload(selectedPrevious.map((row) => row.id)) : {}),
        ...(previousCaseNotes.trim() ? { previousCaseNotes: previousCaseNotes.trim() } : {}),
      });
      // Issue #68: what was typed for this patient must not carry into the next consultation.
      resetNewForm();
      setShowNewForm(false);
    } catch (error) {
      // The caller has already toasted; the code puts the reason next to the field that caused it.
      setOpenErrorCode(personalizationErrorCode(error));
    } finally {
      setOpenPending(false);
    }
  }

  const departmentRequired = departments.length > 1 && !departments.some((department) => department.isPrimary);
  const governing = workflows ? governingDefault(workflows) : undefined;

  return (
    <section aria-label="Consultations" className="bg-card flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2.5 border-b p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Consultations ({rows.length})</h2>
          <Button size="sm" onClick={toggleNewForm} aria-expanded={showNewForm}>
            {showNewForm ? <IconX aria-hidden /> : <IconPlus aria-hidden />}
            {showNewForm ? 'Cancel' : 'New'}
          </Button>
        </div>
        {showNewForm ? (
          <form noValidate onSubmit={handleOpenSubmit} className="flex flex-col gap-2">
            <Label htmlFor="scribe-patient-id">
              Patient ID{' '}
              <span aria-hidden className="text-destructive">
                *
              </span>
            </Label>
            <div className="flex gap-2">
              <Input
                id="scribe-patient-id"
                value={patientId}
                onChange={(event) => setPatientId(event.target.value)}
                required
                aria-required="true"
                aria-invalid={!!patientIdError}
                aria-describedby={patientIdError ? 'scribe-patient-id-error' : undefined}
                placeholder="e.g. patient-0001"
                autoFocus
                list="scribe-patient-id-suggestions"
                autoComplete="off"
              />
              <Button type="submit" disabled={openPending}>
                Open
              </Button>
            </div>
            {/* Patient lookup: ids from this clinician's own consultation history. Native
                <datalist> — no registry to query, no custom popover to build; the browser's
                own combobox affordance covers "pick a returning patient" while the input
                stays a real free-text field for a first-time one. */}
            <datalist id="scribe-patient-id-suggestions">
              {patientSuggestions.map((id) => (
                <option key={id} value={id} />
              ))}
            </datalist>
            {patientIdError ? (
              <p id="scribe-patient-id-error" className="text-destructive text-sm">
                {patientIdError}
              </p>
            ) : null}
            {/* Department scoping — all four states are explained (P-4).
                The catalog used to be an ADMIN read that 403'd under
                impersonation, and every failure collapsed to the same silent
                blank. It is now the clinician-plane `users/me/departments`,
                and when it is genuinely empty or unreadable the clinician is
                TOLD, with the consequence spelled out. */}
            {departmentsLoading ? (
              <>
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-9 w-full" />
              </>
            ) : departments.length > 1 ? (
              <>
                <Label htmlFor="scribe-department">
                  Department
                  {departmentRequired ? (
                    <span aria-hidden className="text-destructive">
                      {' '}
                      *
                    </span>
                  ) : null}
                </Label>
                <Select
                  value={selectedDepartmentId}
                  onValueChange={(next) => {
                    setDepartmentMissing(false);
                    setOpenErrorCode(null);
                    onDepartmentChange?.(next);
                  }}
                >
                  <SelectTrigger id="scribe-department" className="w-full" aria-required={departmentRequired || undefined}>
                    <SelectValue placeholder="Choose a department" />
                  </SelectTrigger>
                  <SelectContent>
                    {departments.map((department) => (
                      <SelectItem key={department.id} value={department.id}>
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{department.name}</span>
                          {department.isPrimary ? <Badge variant="secondary">Default</Badge> : null}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-xs">
                  {departmentRequired
                    ? 'Choose the department this consultation belongs to — you have no default department.'
                    : 'Starts on your default department. It sets the department\u2019s workflows, note templates and writing style.'}
                </p>
                {departmentMissing || openErrorCode === 'DEPARTMENT_REQUIRED' || openErrorCode === 'DEPARTMENT_NOT_ASSIGNED' ? (
                  <p role="alert" className="text-destructive text-sm">
                    {OPEN_ERROR_MESSAGES[openErrorCode ?? 'DEPARTMENT_REQUIRED']}
                  </p>
                ) : null}
              </>
            ) : departments.length === 1 ? (
              // One department: nothing to choose. The screen still sends it, so the open does not
              // depend on a default having been set.
              departmentMissing || openErrorCode === 'DEPARTMENT_NOT_ASSIGNED' ? (
                <p role="alert" className="text-destructive text-sm">
                  {OPEN_ERROR_MESSAGES.DEPARTMENT_NOT_ASSIGNED}
                </p>
              ) : null
            ) : (
              <DepartmentScopingNotice unavailable={departmentsError} />
            )}
            {/*
 Workflow selection. shipped
                `session.open({ workflowDefinitionSlug })` and the discovery route that says
                which slugs are accepted; nothing in the console offered the choice, so a
                clinician always got whatever the assignment cascade picked. `undefined` keeps
                the control off entirely for callers that do not wire it. 
*/}
            {workflows === undefined ? null : workflowsLoading ? (
              <>
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-9 w-full" />
              </>
            ) : workflows === null ? (
              <WorkflowSelectionNotice unavailable />
            ) : workflows.length === 0 ? (
              <WorkflowSelectionNotice unavailable={false} />
            ) : (
              <>
                <Label htmlFor="scribe-workflow">Workflow</Label>
                <Select
                  value={selectedWorkflowSlug || ASSIGNED_WORKFLOW}
                  onValueChange={(next) => {
                    setOpenErrorCode(null);
                    onWorkflowChange?.(next === ASSIGNED_WORKFLOW ? '' : next);
                  }}
                >
                  <SelectTrigger id="scribe-workflow" className="w-full" aria-invalid={openErrorCode === 'WORKFLOW_NOT_IN_DEPARTMENT' || undefined}>
                    {/* `SelectValue` would mirror the whole option row (helper text + slug) into the trigger. */}
                    <SelectValue>
                      {selectedWorkflowSlug
                        ? (workflows.find((workflow) => workflow.slug === selectedWorkflowSlug)?.name ?? selectedWorkflowSlug)
                        : `Use assigned workflow${governing ? ` (${governing.name})` : ''}`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {/* The default: no slug leaves the department → tenant assignment in
                        charge, which is what the tenant actually configured. The default that
                        will govern is NAMED here rather than sent, so a department's own
                        assignment is never overridden by a pre-picked slug. */}
                    <SelectItem value={ASSIGNED_WORKFLOW}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">Use assigned workflow</span>
                        <span className="text-muted-foreground truncate text-xs">
                          the department or tenant assignment decides{governing ? ` \u00b7 default: ${governing.name}` : ''}
                        </span>
                      </span>
                    </SelectItem>
                    {workflows.some((workflow) => workflow.tier) ? (
                      <>
                        {workflows.some((workflow) => workflow.tier === 'department') ? (
                          <SelectGroup>
                            <SelectLabel>Department workflows</SelectLabel>
                            {workflows
                              .filter((workflow) => workflow.tier === 'department')
                              .map((workflow) => (
                                <WorkflowOption key={workflow.slug} workflow={workflow} />
                              ))}
                          </SelectGroup>
                        ) : null}
                        {workflows.some((workflow) => workflow.tier !== 'department') ? (
                          <SelectGroup>
                            <SelectLabel>Hospital workflows</SelectLabel>
                            {workflows
                              .filter((workflow) => workflow.tier !== 'department')
                              .map((workflow) => (
                                <WorkflowOption key={workflow.slug} workflow={workflow} />
                              ))}
                          </SelectGroup>
                        ) : null}
                      </>
                    ) : (
                      workflows.map((workflow) => <WorkflowOption key={workflow.slug} workflow={workflow} />)
                    )}
                  </SelectContent>
                </Select>
                {openErrorCode === 'WORKFLOW_NOT_IN_DEPARTMENT' ? (
                  <p role="alert" className="text-destructive text-sm">
                    {OPEN_ERROR_MESSAGES.WORKFLOW_NOT_IN_DEPARTMENT}
                  </p>
                ) : null}
                <p className="text-muted-foreground text-xs">
                  Governs this consultation&apos;s realtime and drafting agents. An explicit pick overrides the department and tenant assignment.
                </p>
              </>
            )}

            {/* TASK-932 §3.7 — VISIT TYPE. Not a field of its own on the wire: the platform
                derives the visit type from `parentConsultationId` (`SummaryService.visitType`),
                and the department workflows branch on it (`n_visit`). So the control writes a
                parent, and says plainly that a revisit needs one. */}
            <fieldset className="flex flex-col gap-1.5">
              <legend className="text-sm font-medium">Visit type</legend>
              <div role="radiogroup" aria-label="Visit type" className="flex gap-2">
                {(
                  [
                    { value: 'new-visit', label: 'New visit' },
                    { value: 'revisit', label: 'Revisit' },
                  ] as const
                ).map((option) => (
                  <Button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={visitType === option.value}
                    variant={visitType === option.value ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => {
                      setVisitType(option.value);
                      if (option.value === 'new-visit') setPreviousVisitIds([]);
                    }}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
              {visitType === 'revisit' ? (
                parentCandidates.length > 0 ? (
                  <>
                    <fieldset className="flex flex-col gap-2" aria-describedby="scribe-previous-visits-help">
                      <legend className="text-sm font-medium">Previous consultations</legend>
                      {selectedPrevious.length > 0 ? (
                        <ul aria-label="Selected previous consultations" className="flex flex-wrap gap-1.5">
                          {selectedPrevious.map((row) => {
                            const label = row.createdAt ? formatDateTime(row.createdAt) : row.id;
                            return (
                              <li key={row.id}>
                                <Badge variant="secondary" className="gap-1 pr-0.5">
                                  {label}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-5"
                                    aria-label={`Remove ${label}`}
                                    onClick={() => togglePreviousVisit(row.id, false)}
                                  >
                                    <IconX aria-hidden className="size-3" />
                                  </Button>
                                </Badge>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                        {parentCandidates.map((row) => {
                          const checked = previousVisitIds.includes(row.id);
                          const boxId = `scribe-previous-visit-${row.id}`;
                          return (
                            <div key={row.id} className="flex min-h-8 items-center gap-2">
                              <Checkbox
                                id={boxId}
                                checked={checked}
                                disabled={!checked && selectedPrevious.length >= MAX_PREVIOUS_VISITS}
                                onCheckedChange={(next) => togglePreviousVisit(row.id, next === true)}
                              />
                              <Label htmlFor={boxId} className="flex min-w-0 items-center gap-1.5 font-normal">
                                <span className="truncate">{row.createdAt ? formatDateTime(row.createdAt) : row.id}</span>
                                <span className="text-muted-foreground truncate text-xs">{statusMeta(row.status).label}</span>
                              </Label>
                            </div>
                          );
                        })}
                      </div>
                    </fieldset>
                    <p id="scribe-previous-visits-help" className="text-muted-foreground text-xs">
                      A revisit is declared by naming the visit it follows; pick up to {MAX_PREVIOUS_VISITS}. The newest is the visit this one
                      follows. Leave all unticked and this opens as a new visit.
                    </p>
                  </>
                ) : (
                  <p role="status" className="text-muted-foreground text-xs">
                    No earlier consultation for this patient is visible to you, so this will open as a new visit.
                  </p>
                )
              ) : null}
            </fieldset>

            {/* TASK-932 §3.7, relabelled by TASK-1001 OD-12 — the consultation's SPOKEN (source)
                language, sent as `open({ language })`. It never chooses what the NOTE is written in:
                that is the tenant's output-language policy, else the platform default (English).
                The footer's STT language mode is the capture-time decoding control. The prop and
                id names still say "summary" (historical); the control, its values and its payload
                are unchanged. */}
            {summaryLanguages === undefined ? null : (
              <>
                <Label htmlFor="scribe-summary-language">Spoken language</Label>
                <Select
                  value={selectedSummaryLanguage || UNDECLARED_LANGUAGE}
                  onValueChange={(next) => onSummaryLanguageChange?.(next === UNDECLARED_LANGUAGE ? '' : next)}
                >
                  <SelectTrigger id="scribe-summary-language" aria-describedby="scribe-summary-language-help" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={UNDECLARED_LANGUAGE}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">Not declared</span>
                        <span className="text-muted-foreground truncate text-xs">none recorded</span>
                      </span>
                    </SelectItem>
                    {summaryLanguages.map((language) => (
                      <SelectItem key={language.tag} value={language.tag}>
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{language.label}</span>
                          <span className="text-muted-foreground truncate font-mono text-xs">{language.tag}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p id="scribe-summary-language-help" className="text-muted-foreground text-xs">
                  The language spoken in this consultation. The note&apos;s language is set by the tenant&apos;s output-language policy (English by
                  default), not by this.
                </p>
              </>
            )}

            {/* TASK-932 §3.7 — the PRIOR RECORD. Submitted as a case note BEFORE recording
                starts, which is what the warm-start pre-summary node reads. */}
            <Label htmlFor="scribe-previous-case-notes">Previous case notes</Label>
            <Textarea
              id="scribe-previous-case-notes"
              value={previousCaseNotes}
              onChange={(event) => setPreviousCaseNotes(event.target.value)}
              placeholder="Paste the patient's prior case notes, if you have them."
              rows={4}
              className="resize-none"
            />
            <p className="text-muted-foreground text-xs">
              Added to the consultation before recording starts, so the pre-summary has the prior record to work from.
            </p>
          </form>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="relative flex items-center">
              <IconSearch aria-hidden className="text-muted-foreground absolute left-2.5 size-4" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search loaded consultations"
                aria-label="Search consultations"
                aria-describedby="scribe-consultations-search-scope"
                className="pl-8"
              />
            </div>
            {/* TASK-973 RC-2 — honest about scope: this filters the loaded
                page only (see the `filtered` memo above for why it cannot
                be a server search yet). */}
            <p id="scribe-consultations-search-scope" className="text-muted-foreground text-xs">
              Searches the {rows.length} most recently loaded consultations, not your full history.
            </p>
          </div>
        )}
      </div>

      {/* tabIndex 0 — WCAG 2.1.1/2.1.3: while loading or empty this pane
          scrolls with no focusable child, so a keyboard user cannot reach
          its content. axe `scrollable-region-focusable`, impact serious. */}
      <div tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-2">
        {isLoading ? (
          <div className="flex flex-col gap-2 p-1" aria-hidden>
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="flex items-center gap-2.5 rounded-lg p-2.5">
                <Skeleton className="size-8 shrink-0 rounded-full" />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <p role="alert" className="text-destructive px-2 py-3 text-sm">
            {error}
          </p>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={IconInbox}
            title={query ? 'No matches' : 'No consultations yet'}
            description={
              query
                ? 'No match among the loaded consultations. It may exist further back than this list searches.'
                : 'Open one with New to start a session.'
            }
          />
        ) : (
          <ul className="flex list-none flex-col gap-0.5">
            {filtered.map((row) => {
              const meta = statusMeta(row.status);
              const selected = row.id === selectedId;
              const recording = selected && activeIsRecording;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(row)}
                    aria-current={selected ? 'true' : undefined}
                    className={cn(
                      'hover:bg-muted focus-visible:ring-ring flex w-full items-start gap-2.5 rounded-lg p-2.5 text-left focus-visible:ring-2 focus-visible:outline-none',
                      selected && 'bg-accent shadow-[inset_2px_0_0_var(--primary)]',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium',
                        selected ? 'bg-ai text-ai-foreground' : 'bg-secondary text-secondary-foreground',
                      )}
                    >
                      {initials(row.patientId)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-medium">{row.patientId}</span>
                        {row.createdAt ? (
                          <span className="text-muted-foreground shrink-0 font-mono text-xs">{formatDateTime(row.createdAt)}</span>
                        ) : null}
                      </span>
                      <span className="flex items-center gap-1.5">
                        {recording ? (
                          <Badge variant="destructive" className="gap-1.5">
                            <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current" />
                            REC
                          </Badge>
                        ) : (
                          <StatusBadge label={meta.label} colorRole={meta.role} />
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
