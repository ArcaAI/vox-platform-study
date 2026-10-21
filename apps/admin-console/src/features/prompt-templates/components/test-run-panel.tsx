'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { IconBuildingCommunity, IconCheck, IconPlayerPlay, IconPlayerStop, IconPlus, IconRefresh, IconSelector, IconShieldX, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader } from '@arcaai/ui/components/shadcn/card';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@arcaai/ui/components/shadcn/command';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@arcaai/ui/components/shadcn/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Separator } from '@arcaai/ui/components/shadcn/separator';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@arcaai/ui/components/shadcn/toggle-group';
import { GatewayError } from '@/shared/api';
import { useModelCatalogue } from '@/shared/catalog';
import { formatDateTime, formatNumber, formatPercent, formatRelativeTime } from '@/shared/format';
import { guardrailCategoryLabel, guardrailCheckLabel } from '@/shared/guardrail';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { formatCostEstimate, formatLatency } from '@/shared/run-metrics';
import { useTaskStream } from '@/shared/streams';
import {
  useAssignDepartment,
  useFinalizeTemplateTest,
  useDepartments,
  useEvalGoldenCases,
  useEvalGoldenSets,
  useTemplate,
  useTestTemplate,
  useUsageAnalytics,
  useUsageRecords,
  useUsageStats,
  useVersions,
} from '../api/hooks';
import type {
  AssignDepartmentRequest,
  EvalGoldenCase,
  InlinePromptEdit,
  PromptTemplate,
  PromptTestAck,
  PromptTestResult,
  PromptUsageByDay,
  PromptUsageRecord,
  PromptVariableDeclaration,
} from '../api/types';

/**
 * TASK-890 J2-10 — the declarations are typed, so the inputs are too: a `date`
 * gets a date picker (a free-text date reached the model as a midnight-UTC
 * timestamp), a `number` a numeric field, a `boolean` a two-value select
 * (`booleans` are handled separately below — an `<input type="checkbox">`
 * cannot express "unset", which is what an optional variable needs).
 * `json` stays free text: it is edited as source.
 */
const INPUT_TYPE: Partial<Record<PromptVariableDeclaration['type'], string>> = {
  date: 'date',
  number: 'number',
  string: 'text',
  json: 'text',
};

/** Sentinel Select values — Radix Select rejects an empty-string item value. */
const TENANT_DEFAULT = '__tenant_default__';
const DRAFT_VERSION = '__draft__';
/** TASK-1085 — the unsaved Overview edit, offered only while one exists. */
const INLINE_VERSION = '__inline__';

type ExampleSource = 'sample' | 'golden';

const SLOT_OPTIONS = [
  { value: 'preSummaryPromptId', label: 'Pre-summary' },
  { value: 'newPatientPromptId', label: 'New patient' },
  { value: 'revisitPromptId', label: 'Revisit' },
] as const;

type SlotField = (typeof SLOT_OPTIONS)[number]['value'];

/** Self-hosted engines hold a model in memory; anything else is a hosted API with nothing to load. */
const SELF_HOSTED_CLASSES = new Set(['engine-served', 'platform-self-host']);

/** Sum of the analytics day buckets falling in the trailing 30-day window. */
function runsInLast30Days(byDay: PromptUsageByDay[]): number {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return byDay.filter((bucket) => bucket.day >= cutoff).reduce((sum, bucket) => sum + bucket.count, 0);
}

/** One "Recent runs" row. Server metrics exist only on test runs; a row without them shows dashes, never zeros. */
function RecentRunRow({ run }: { run: PromptUsageRecord }) {
  const runMetrics = run.runMetrics ?? null;
  const tokens = runMetrics && (runMetrics.inputTokens !== null || runMetrics.outputTokens !== null) ? (runMetrics.inputTokens ?? 0) + (runMetrics.outputTokens ?? 0) : null;
  return (
    <TableRow>
      <TableCell className="font-mono">
        {run.promptVersionNumber !== null && run.promptVersionNumber !== undefined ? `v${run.promptVersionNumber}` : '\u2014'}
        {run.source === 'PROMPT_TEST' ? (
          <span className="text-muted-foreground font-sans">
            {' '}
            · test{run.inline ? ' · unsaved edit' : ''}
          </span>
        ) : null}
      </TableCell>
      <TableCell>{formatRelativeTime(run.createdAt)}</TableCell>
      <TableCell className="tabular-nums">{formatLatency(runMetrics?.latencyMs)}</TableCell>
      <TableCell className="tabular-nums" title={runMetrics ? `${formatNumber(runMetrics.inputTokens)} in, ${formatNumber(runMetrics.outputTokens)} out` : undefined}>
        {formatNumber(tokens)}
      </TableCell>
      <TableCell className="tabular-nums">{formatCostEstimate(runMetrics?.costEstimate)}</TableCell>
    </TableRow>
  );
}

function StatRow({ label, loading, children }: { label: string; loading: boolean; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-sm">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="tabular-nums">{loading ? <Skeleton className="h-4 w-14" /> : children}</dd>
    </div>
  );
}

/** Plain words for the authoring-time screening codes (TASK-1047), shown beside the check that fired. */
const SCREENING_CODE_LABELS: Record<string, string> = {
  PROMPT_SCREENING_INJECTION: 'Instruction-override attempt',
  PROMPT_SCREENING_UNSAFE: 'Unsafe content',
  PROMPT_CONTAINS_PII: 'Patient identifiers in the prompt text',
  PROMPT_SCREENING_UNAVAILABLE: 'Screening could not run',
};

type ScreeningFinding = { code: string; reason?: string; check?: string };

/**
 * TASK-1085 — the prompt-screening outcome of an unsaved-edit run (409 `PROMPT_SCREENING_REFUSED` /
 * 503 `PROMPT_SCREENING_UNAVAILABLE`, the same body approve answers), or `null` for any other error.
 */
function screeningOutcome(error: unknown): { unavailable: boolean; findings: ScreeningFinding[] } | null {
  if (!(error instanceof GatewayError) || typeof error.details !== 'object' || error.details === null) return null;
  const body = error.details as Record<string, unknown>;
  const refused = error.status === 409 && body.reason === 'PROMPT_SCREENING_REFUSED';
  const unavailable = error.status === 503 && body.code === 'PROMPT_SCREENING_UNAVAILABLE';
  if (!refused && !unavailable) return null;
  const findings = Array.isArray(body.findings)
    ? body.findings.filter((entry): entry is ScreeningFinding => typeof entry === 'object' && entry !== null && typeof (entry as ScreeningFinding).code === 'string')
    : [];
  return { unavailable, findings };
}

function checkWords(value: string): string {
  const label = guardrailCheckLabel(value);
  return label === value ? guardrailCategoryLabel(value) : label;
}

/**
 * A refused (or unscreenable) unsaved edit, as a persistent block rather than a toast — the author
 * needs to read what tripped the check, fix the text, and try again. Same visual language as the
 * shared guardrail block panel.
 */
function ScreeningRefusalPanel({ outcome, onRetry }: { outcome: { unavailable: boolean; findings: ScreeningFinding[] }; onRetry: () => void }) {
  const blocking = outcome.findings.filter((finding) => finding.code !== 'PROMPT_SCREENING_UNAVAILABLE');
  return (
    <div role="alert" className="bg-destructive/5 border-destructive/30 flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <IconShieldX aria-hidden className="text-destructive size-4 shrink-0" />
        <p className="text-destructive text-sm font-medium">
          {outcome.unavailable ? 'The safety check could not screen your unsaved edit' : 'A safety check stopped your unsaved edit'}
        </p>
      </div>
      <p className="text-sm">
        {outcome.unavailable
          ? 'Unsaved edits are screened before they run, and the screen is not answering right now. Nothing ran and nothing was saved. Try again shortly.'
          : 'Nothing ran and nothing was saved. Change the prompt text the check names below, then test again.'}
      </p>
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
      <div className="pt-1">
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          <IconRefresh aria-hidden />
          Try again
        </Button>
      </div>
    </div>
  );
}

/**
 * Assign the selected template to one of a department's prompt slots. The
 * gateway body requires the DEPARTMENT row's expectedVersion (E.2),
 * which the departments list read supplies per row.
 */
function AssignDepartmentDialog({
  template,
  open,
  onOpenChange,
}: {
  template: PromptTemplate;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const departmentsQuery = useDepartments();
  const assign = useAssignDepartment();
  const [departmentId, setDepartmentId] = useState('');
  const [slot, setSlot] = useState<SlotField>('preSummaryPromptId');

  const departments = departmentsQuery.data ?? [];
  const department = departments.find((row) => row.id === departmentId) ?? null;

  function handleOpenChange(next: boolean) {
    if (!next) {
      setDepartmentId('');
      setSlot('preSummaryPromptId');
      assign.reset();
    }
    onOpenChange(next);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!department) return;
    const body: AssignDepartmentRequest = {
      departmentId: department.id,
      expectedVersion: department.version,
      [slot]: template.id,
    };
    assign.mutate(body, {
      onSuccess: () => {
        toast.success(`Assigned to ${department.code ?? department.name ?? department.id}`);
        handleOpenChange(false);
      },
      onError: (error) => toast.error(error instanceof GatewayError ? error.message : 'Could not assign the department.'),
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Assign to department</DialogTitle>
          <DialogDescription>
            Pins <span className="text-foreground font-medium">{template.name}</span> into a department prompt slot.{' '}
            <span className="font-mono text-xs">POST assign-department</span> (requires manage:Department).
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="assign-department-id">
              Department{' '}
              <span aria-hidden className="text-destructive">
                *
              </span>
            </Label>
            <Select value={departmentId} onValueChange={setDepartmentId}>
              <SelectTrigger id="assign-department-id" className="w-full">
                <SelectValue placeholder={departmentsQuery.isPending ? 'Loading departments\u2026' : 'Pick a department\u2026'} />
              </SelectTrigger>
              <SelectContent>
                {departments.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.code ?? row.name ?? row.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!departmentsQuery.isPending && departments.length === 0 ? (
              <p className="text-muted-foreground text-xs">No departments exist in this tenant yet.</p>
            ) : null}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="assign-department-slot">Prompt slot</Label>
            <Select value={slot} onValueChange={(next) => setSlot(next as SlotField)}>
              <SelectTrigger id="assign-department-slot" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SLOT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={assign.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!department || assign.isPending}>
              {assign.isPending ? <Spinner /> : null}
              Assign
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Searchable combobox over one golden set's cases (PHI-safe metadata only —
 * see `EvalGoldenCase`). Client-side fuzzy filter over the fetched page
 * (`GoldenCaseListParams` carries no `search` param upstream); disabled until
 * a golden set is picked.
 */
function GoldenCasePicker({ goldenSetId, value, onChange }: { goldenSetId: string; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const casesQuery = useEvalGoldenCases(goldenSetId || null, { limit: 200 });
  const cases = casesQuery.data?.items ?? [];
  const selected = cases.find((row) => row.id === value) ?? null;

  function caseLabel(row: EvalGoldenCase): string {
    return row.label?.trim() || row.id;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id="test-run-golden-case"
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={!goldenSetId}
          className={cn(
            'border-input flex min-h-9 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm outline-none',
            'hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
          )}
        >
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>
            {selected ? caseLabel(selected) : goldenSetId ? 'Search golden cases…' : 'Pick a golden set first'}
          </span>
          <IconSelector aria-hidden="true" className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[--radix-popover-trigger-width] min-w-64 p-0">
        <Command>
          <CommandInput placeholder="Search golden cases…" />
          <CommandList>
            {casesQuery.isFetching ? (
              // Rule 10: skeleton rows matching the CommandItem list this
              // replaces (one line each, ragged widths like real labels).
              <div aria-hidden="true" className="flex flex-col gap-2 p-2">
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-5/6" />
                <Skeleton className="h-6 w-2/3" />
              </div>
            ) : cases.length === 0 ? (
              <div className="text-muted-foreground py-6 text-center text-sm">No cases in this set.</div>
            ) : (
              <CommandGroup>
                {cases.map((row) => {
                  const active = row.id === value;
                  return (
                    <CommandItem
                      key={row.id}
                      value={`${caseLabel(row)} ${row.id}`}
                      onSelect={() => {
                        onChange(row.id);
                        setOpen(false);
                      }}
                    >
                      <span className="flex-1 truncate">{caseLabel(row)}</span>
                      {active ? <IconCheck aria-hidden="true" className="text-foreground size-4" /> : null}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Frame 32 panel (c): test the selected template, assign it to a department
 * slot, and summarize usage (analytics/usage
 * + :id/usage + a usage-records peek). Parents key this by template id.
 *
 * TASK-1085 — `unsavedEdit` is the Overview form's edit while its content or variables differ from
 * the saved row; it is offered as "Your unsaved edit" in the Version picker and runs `inline`.
 * Bumping `testEditRequest` (the Overview's "Test this edit") selects it.
 */
export function TestRunPanel({
  template,
  unsavedEdit = null,
  testEditRequest = 0,
}: {
  template: PromptTemplate;
  unsavedEdit?: InlinePromptEdit | null;
  testEditRequest?: number;
}) {
  // Detail read keeps the ETag the finalize step must present as If-Match.
  const detail = useTemplate(template.id);
  const runTest = useTestTemplate();
  const usageStats = useUsageStats(template.id);
  const analytics = useUsageAnalytics(template.id);
  const recentRuns = useUsageRecords({ promptTemplateId: template.id, page: 0, limit: 5 });
  const versionsQuery = useVersions(template.id);
  const [assignOpen, setAssignOpen] = useState(false);

  // TASK-890 §3.6 — one input per declared variable, pre-filled with its
  // `default` when present. A free-form key/value fallback covers everything
  // the template references that was never declared (or, for a template with
  // no declarations at all, every variable it needs).
  const [versionChoice, setVersionChoice] = useState(() => (testEditRequest > 0 && unsavedEdit ? INLINE_VERSION : DRAFT_VERSION));
  // "Test this edit" asks for the unsaved edit — adjust during render, not in an effect.
  const [seenTestEditRequest, setSeenTestEditRequest] = useState(testEditRequest);
  if (testEditRequest !== seenTestEditRequest) {
    setSeenTestEditRequest(testEditRequest);
    if (unsavedEdit) setVersionChoice(INLINE_VERSION);
  }
  // The edit went away (saved, or reverted): the picker falls back to the saved draft.
  const effectiveVersionChoice = versionChoice === INLINE_VERSION && !unsavedEdit ? DRAFT_VERSION : versionChoice;
  const testingEdit = effectiveVersionChoice === INLINE_VERSION && unsavedEdit !== null;
  const declaredVariables = (testingEdit ? unsavedEdit.variables : template.declaredVariables) ?? [];
  const [declaredValues, setDeclaredValues] = useState<Record<string, string>>({});
  const [freeFormVariables, setFreeFormVariables] = useState<{ key: string; value: string }[]>([]);
  const runVariables: Record<string, string> = {
    ...Object.fromEntries(
      declaredVariables
        .map((declaration) => [declaration.name, declaredValues[declaration.name] ?? declaration.default ?? ''])
        .filter(([, value]) => value !== ''),
    ),
    ...Object.fromEntries(freeFormVariables.filter((row) => row.key.trim()).map((row) => [row.key.trim(), row.value])),
  };

  // Example data: "Paste sample" (free text) XOR "Golden case" (picked from a
  // golden set). Switching source clears the OTHER input so the payload can
  // never carry both fields at once.
  const [exampleSource, setExampleSource] = useState<ExampleSource>('sample');
  const [sampleInput, setSampleInput] = useState('');
  const [goldenSetId, setGoldenSetId] = useState('');
  const [goldenCaseId, setGoldenCaseId] = useState('');
  const goldenSetsQuery = useEvalGoldenSets({ limit: 200 }, { enabled: exampleSource === 'golden' });
  const goldenSets = goldenSetsQuery.data?.items ?? [];

  function handleSourceChange(next: string) {
    if (!next || next === exampleSource) return;
    setExampleSource(next as ExampleSource);
    if (next === 'golden') {
      setSampleInput('');
    } else {
      setGoldenSetId('');
      setGoldenCaseId('');
    }
  }

  // Provider/model: nothing selected ("Tenant default") omits `modelId` so the
  // tenant's ASSIGNED TEXT_GENERATION agent resolves server-side (TASK-876).
  // TASK-890 §3.7 — the tenant catalogue (BYO connections first, then the
  // single "Hope provider"), not the playground's `text-generations/providers`
  // list; `modelChoice` is a catalogue `AiModel` row id, resolved to its wire
  // provider/model SERVER-SIDE (the console never sees the routing identifier).
  const catalogueQuery = useModelCatalogue({ taskType: 'TEXT_GENERATION' });
  const providers = catalogueQuery.data?.providers ?? [];
  const models = catalogueQuery.data?.models ?? [];
  const [providerChoice, setProviderChoice] = useState(TENANT_DEFAULT);
  const [modelChoice, setModelChoice] = useState(TENANT_DEFAULT);
  const modelsForProvider = models.filter((model) => model.providerId === providerChoice);

  const [dryRun, setDryRun] = useState(true);
  const versions = [...(versionsQuery.data ?? [])].sort((a, b) => b.versionNumber - a.versionNumber);

  // BUG-018 run state. POST :id/test now ACKS immediately (the blocking call
  // always 524'd at the CDN); the generation arrives over the TEXT task SSE and
  // only the finalize step writes, so the ETag is still owed to THAT call.
  const finalize = useFinalizeTemplateTest();
  const [ack, setAck] = useState<PromptTestAck | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [result, setResult] = useState<PromptTestResult | null>(null);
  const stream = useTaskStream(taskId);

  // Finalize persists the row's NEW version, so consecutive runs stay
  // OCC-consistent without refetching the detail read.
  const etag = result ? `"${result.version}"` : (detail.data?.etag ?? null);
  const occError =
    finalize.error instanceof GatewayError && (finalize.error.isVersionConflict || finalize.error.isMissingPrecondition) ? finalize.error : null;
  const missingGoldenCase = exampleSource === 'golden' && !goldenCaseId;

  // One finalize per task, and one error toast per task — the stream's state is
  // re-rendered many times before it settles.
  // TASK-1080 F15 — browser-side timings (click → first chunk → terminal frame), the FALLBACK for the
  // server-measured metrics TASK-1083 returns from finalize.
  const runStartedAtRef = useRef<number | null>(null);
  const [metrics, setMetrics] = useState<{ firstTokenMs?: number; durationMs?: number }>({});
  const finalizedTaskRef = useRef<string | null>(null);
  const notifiedTaskRef = useRef<string | null>(null);
  // The `versionNumber` THIS run was started with. Scoring happens at finalize
  // and reads the tested content/variables, so a pinned-version run must be
  // finalized against the same snapshot — the version picker may well have moved
  // on while the stream was running.
  const runVersionRef = useRef<number | undefined>(undefined);
  // TASK-1085 — the unsaved edit THIS run tested, frozen at Run: finalize scores what ran, even if the
  // author keeps typing while it streams.
  const runInlineRef = useRef<InlinePromptEdit | undefined>(undefined);

  const finalizeMutate = finalize.mutate;
  useEffect(() => {
    if (!taskId || stream.status !== 'done') return;
    if (finalizedTaskRef.current === taskId || !etag) return;
    finalizedTaskRef.current = taskId;
    finalizeMutate(
      { id: template.id, taskId, etag, versionNumber: runVersionRef.current, inline: runInlineRef.current },
      {
        onSuccess: (persisted) => setResult(persisted),
        onError: (error) => {
          // A 412/428 renders the inline OCC alert instead of a toast.
          if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) return;
          toast.error(error instanceof GatewayError ? error.message : 'The run finished but its score could not be saved.');
        },
      },
    );
  }, [taskId, stream.status, etag, finalizeMutate, template.id]);

  // A failed/dropped stream keeps whatever streamed so far — the panel stays
  // re-runnable rather than resetting the user's work.
  useEffect(() => {
    if (!taskId || (stream.status !== 'failed' && stream.status !== 'error')) return;
    if (notifiedTaskRef.current === taskId) return;
    notifiedTaskRef.current = taskId;
    toast.error(stream.error ?? 'The test run stream failed.');
  }, [taskId, stream.status, stream.error]);

  const hasContent = stream.content.length > 0;
  const streamEnded = !!taskId && ['done', 'failed', 'error', 'closed'].includes(stream.status);
  useEffect(() => {
    if (!taskId || !hasContent || runStartedAtRef.current === null) return;
    const elapsed = performance.now() - runStartedAtRef.current;
    setMetrics((previous) => (previous.firstTokenMs === undefined ? { ...previous, firstTokenMs: elapsed } : previous));
  }, [taskId, hasContent]);
  useEffect(() => {
    if (!streamEnded || runStartedAtRef.current === null) return;
    const elapsed = performance.now() - runStartedAtRef.current;
    setMetrics((previous) => (previous.durationMs === undefined ? { ...previous, durationMs: elapsed } : previous));
  }, [streamEnded]);

  // TASK-1083 — the SERVER-measured metrics (finalize answer) are authoritative; each value falls back
  // to what this browser timed / the stream reported only while the server has not measured it.
  const serverMetrics = result?.runMetrics ?? null;
  const shownFirstMs = serverMetrics?.ttftMs ?? metrics.firstTokenMs;
  const shownDurationMs = serverMetrics?.latencyMs ?? metrics.durationMs;
  const serverTokens =
    serverMetrics && (serverMetrics.inputTokens !== null || serverMetrics.outputTokens !== null)
      ? { input: serverMetrics.inputTokens ?? 0, output: serverMetrics.outputTokens ?? 0 }
      : null;
  const shownTokens = serverTokens
    ? { ...serverTokens, total: serverTokens.input + serverTokens.output }
    : stream.usage
      ? { input: stream.usage.prompt_tokens, output: stream.usage.completion_tokens, total: stream.usage.total_tokens }
      : null;

  const streaming = !!taskId && (stream.status === 'connecting' || stream.status === 'streaming');
  const running = runTest.isPending || streaming || finalize.isPending;

  function handleRun() {
    if (missingGoldenCase || running) return;
    const modelId = providerChoice !== TENANT_DEFAULT && modelChoice !== TENANT_DEFAULT ? modelChoice : undefined;
    const inline = testingEdit ? unsavedEdit : undefined;
    const versionNumber = !inline && effectiveVersionChoice !== DRAFT_VERSION ? Number(effectiveVersionChoice) : undefined;
    runVersionRef.current = versionNumber;
    runInlineRef.current = inline;
    runStartedAtRef.current = performance.now();
    setMetrics({});
    setAck(null);
    setTaskId(null);
    setResult(null);
    finalize.reset();
    runTest.mutate(
      {
        id: template.id,
        body: {
          ...(exampleSource === 'sample' ? { sampleInput: sampleInput || undefined } : { goldenCaseId }),
          dryRun,
          ...(modelId ? { modelId } : {}),
          ...(versionNumber !== undefined ? { versionNumber } : {}),
          ...(inline ? { inline } : {}),
          ...(Object.keys(runVariables).length > 0 ? { variables: runVariables } : {}),
        },
      },
      {
        onSuccess: (received) => {
          setAck(received);
          // A dry run assembles the prompt only — no task, no stream opened.
          if (received.mode === 'stream' && received.taskId) setTaskId(received.taskId);
        },
        onError: (error) => {
          // A screening refusal renders the persistent panel below instead of a toast.
          if (screeningOutcome(error)) return;
          toast.error(error instanceof GatewayError ? error.message : 'The test run failed.');
        },
      },
    );
  }

  const screening = screeningOutcome(runTest.error);

  function handleStop() {
    stream.close();
    toast.info('Test run stopped. The partial output is kept and nothing was saved.');
  }

  // F14 — the streamed <pre> is NOT a live region (a token-per-announcement firehose); this polite
  // status announces only the transitions.
  const announcement = !ack
    ? ''
    : ack.mode === 'dry-run'
      ? 'Dry run complete. The assembled prompt is shown below.'
      : stream.status === 'done' || result
        ? 'Test run finished.'
        : stream.status === 'failed' || stream.status === 'error'
          ? 'Test run failed.'
          : stream.status === 'closed'
            ? 'Test run stopped.'
            : 'Test run running.';

  // F16 — read-only: the catalogue already says whether a self-hosted model is resident.
  const chosenModel =
    providerChoice !== TENANT_DEFAULT && modelChoice !== TENANT_DEFAULT ? (models.find((model) => model.id === modelChoice) ?? null) : null;
  const coldLoad = !dryRun && chosenModel !== null && SELF_HOSTED_CLASSES.has(chosenModel.providerClass) && chosenModel.readiness === 'loadable';

  // F38 — a free-form row wins over a declared variable of the same name (spread order in `runVariables`).
  const declaredNames = new Set(declaredVariables.map((declaration) => declaration.name));
  const freeFormNameCounts = freeFormVariables.reduce<Record<string, number>>((counts, row) => {
    const key = row.key.trim();
    if (key) counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});

  return (
    <Card className="gap-4 py-4">
      <CardHeader className="px-4">
        <h2 className="flex flex-wrap items-baseline gap-x-2 text-sm leading-none font-medium">
          Test run
          <span aria-hidden className="text-muted-foreground font-mono text-xs font-normal">
            POST :id/test {'\u2192'} SSE
          </span>
        </h2>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-4">
        <OccConflictAlert
          error={occError}
          onReload={() => {
            void detail.refetch();
            runTest.reset();
          }}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="test-run-provider">Provider</Label>
            <Select
              value={providerChoice}
              onValueChange={(next) => {
                setProviderChoice(next);
                setModelChoice(TENANT_DEFAULT);
              }}
            >
              <SelectTrigger id="test-run-provider" className="w-full">
                <SelectValue placeholder={catalogueQuery.isPending ? 'Loading providers\u2026' : undefined} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={TENANT_DEFAULT}>Tenant default</SelectItem>
                {providers.map((provider) => (
                  <SelectItem key={provider.id} value={provider.id} disabled={!provider.usable}>
                    {provider.name}
                    {provider.group === 'byo' ? ' (BYO)' : ''}
                    {provider.usable ? '' : ` (${provider.reason ?? 'unavailable'})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {providerChoice !== TENANT_DEFAULT ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="test-run-model">Model</Label>
              <Select value={modelChoice} onValueChange={setModelChoice}>
                <SelectTrigger id="test-run-model" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={TENANT_DEFAULT}>Tenant default model</SelectItem>
                  {modelsForProvider.map((model) => (
                    <SelectItem key={model.id} value={model.id} disabled={!model.usable}>
                      {model.name}
                      {model.readiness !== 'ready' ? ` \u00b7 ${model.readiness.replace(/_/g, ' ')}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="test-run-version">Version</Label>
          <Select value={effectiveVersionChoice} onValueChange={setVersionChoice}>
            <SelectTrigger id="test-run-version" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {unsavedEdit ? <SelectItem value={INLINE_VERSION}>Your unsaved edit</SelectItem> : null}
              <SelectItem value={DRAFT_VERSION}>Draft (current)</SelectItem>
              {versions.map((version) => (
                <SelectItem key={version.id} value={String(version.versionNumber)}>
                  v{version.versionNumber}
                  {version.versionNumber === template.currentVersionNumber ? ' (current)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {testingEdit ? (
            <p className="text-muted-foreground text-xs">
              Runs the edit you have not saved yet. It is screened by the safety check first, and nothing is saved to the template.
            </p>
          ) : unsavedEdit ? (
            <p className="text-muted-foreground text-xs">The Overview has unsaved changes. Pick &ldquo;Your unsaved edit&rdquo; to test them before saving.</p>
          ) : null}
        </div>
        <div className="flex flex-col gap-3">
          <span className="text-sm font-medium">Variables</span>
          {declaredVariables.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {declaredVariables.map((declaration) => (
                <div key={declaration.name} className="flex flex-col gap-1.5">
                  <Label htmlFor={`test-run-var-${declaration.name}`}>
                    {declaration.name}
                    {declaration.required ? (
                      <span aria-hidden className="text-destructive">
                        {' '}
                        *
                      </span>
                    ) : null}
                  </Label>
                  {declaration.type === 'boolean' ? (
                    <NativeSelect
                      id={`test-run-var-${declaration.name}`}
                      value={declaredValues[declaration.name] ?? declaration.default ?? ''}
                      onChange={(event) => setDeclaredValues((prev) => ({ ...prev, [declaration.name]: event.target.value }))}
                    >
                      <NativeSelectOption value="">{declaration.description ?? 'unset'}</NativeSelectOption>
                      <NativeSelectOption value="true">true</NativeSelectOption>
                      <NativeSelectOption value="false">false</NativeSelectOption>
                    </NativeSelect>
                  ) : (
                    <Input
                      id={`test-run-var-${declaration.name}`}
                      type={INPUT_TYPE[declaration.type] ?? 'text'}
                      value={declaredValues[declaration.name] ?? declaration.default ?? ''}
                      onChange={(event) => setDeclaredValues((prev) => ({ ...prev, [declaration.name]: event.target.value }))}
                      placeholder={declaration.description ?? declaration.type}
                      autoComplete="off"
                    />
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">No declared variables — add any this template references below.</p>
          )}
          <div className="flex flex-col gap-2">
            {freeFormVariables.map((row, index) => {
              const rowName = row.key.trim();
              const warning = !rowName
                ? null
                : declaredNames.has(rowName)
                  ? `“${rowName}” overrides the declared variable of the same name for this run.`
                  : (freeFormNameCounts[rowName] ?? 0) > 1
                    ? `“${rowName}” is listed more than once; the last value wins.`
                    : null;
              return (
                <div key={index} className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label="Variable name"
                      value={row.key}
                      onChange={(event) =>
                        setFreeFormVariables((prev) => prev.map((entry, i) => (i === index ? { ...entry, key: event.target.value } : entry)))
                      }
                      placeholder="name"
                      className="font-mono text-xs"
                      autoComplete="off"
                    />
                    <Input
                      aria-label="Variable value"
                      value={row.value}
                      onChange={(event) =>
                        setFreeFormVariables((prev) => prev.map((entry, i) => (i === index ? { ...entry, value: event.target.value } : entry)))
                      }
                      placeholder="value"
                      className="font-mono text-xs"
                      autoComplete="off"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Remove variable"
                      onClick={() => setFreeFormVariables((prev) => prev.filter((_, i) => i !== index))}
                    >
                      <IconTrash aria-hidden />
                    </Button>
                  </div>
                  {warning ? <p className="text-warning-strong text-xs">{warning}</p> : null}
                </div>
              );
            })}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => setFreeFormVariables((prev) => [...prev, { key: '', value: '' }])}
            >
              <IconPlus aria-hidden />
              Add variable
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Example data</span>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="Example data source"
            value={exampleSource}
            onValueChange={handleSourceChange}
            className="self-start"
          >
            <ToggleGroupItem value="sample">Paste sample</ToggleGroupItem>
            <ToggleGroupItem value="golden">Golden case</ToggleGroupItem>
          </ToggleGroup>
          {exampleSource === 'sample' ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="test-run-sample-input">Sample input</Label>
              <Textarea
                id="test-run-sample-input"
                value={sampleInput}
                onChange={(event) => setSampleInput(event.target.value)}
                placeholder={'Paste a sample transcript excerpt\u2026'}
                className="min-h-24 resize-none font-mono text-xs"
              />
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="test-run-golden-set">Golden set</Label>
                <Select
                  value={goldenSetId}
                  onValueChange={(next) => {
                    setGoldenSetId(next);
                    setGoldenCaseId('');
                  }}
                >
                  <SelectTrigger id="test-run-golden-set" className="w-full">
                    <SelectValue placeholder={goldenSetsQuery.isPending ? 'Loading golden sets\u2026' : 'Pick a golden set\u2026'} />
                  </SelectTrigger>
                  <SelectContent>
                    {goldenSets.map((set) => (
                      <SelectItem key={set.id} value={set.id}>
                        {set.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!goldenSetsQuery.isPending && goldenSets.length === 0 ? (
                  <p className="text-muted-foreground text-xs">No golden sets in this tenant yet.</p>
                ) : null}
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="test-run-golden-case">Golden case</Label>
                <GoldenCasePicker goldenSetId={goldenSetId} value={goldenCaseId} onChange={setGoldenCaseId} />
              </div>
            </div>
          )}
        </div>
        <div className="flex items-start justify-between gap-3 rounded-md border p-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label htmlFor="test-run-dry-run">Dry run</Label>
            <p className="text-muted-foreground text-xs">
              Assemble the prompt only &mdash; no generation is run and nothing is saved to the template.
            </p>
          </div>
          <Switch id="test-run-dry-run" checked={dryRun} onCheckedChange={setDryRun} />
        </div>
        {/* TASK-890 §3.13 (OD-E) — a non-dry run counts against the tenant's LLM quota, same as any other generation. */}
        <p className="text-muted-foreground text-xs">
          {dryRun ? 'Dry run — no tokens are billed.' : "This run counts against the tenant's monthly LLM token quota."}
        </p>
        {coldLoad && chosenModel ? (
          <p role="status" className="text-warning-strong text-xs">
            &ldquo;{chosenModel.name}&rdquo; is not loaded. The first real run will cold-load it, which can take a minute or more before any output
            appears.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!etag || running || missingGoldenCase} onClick={handleRun}>
            {running ? <Spinner /> : <IconPlayerPlay aria-hidden />}
            Run test
          </Button>
          {streaming ? (
            <Button size="sm" variant="outline" onClick={handleStop}>
              <IconPlayerStop aria-hidden />
              Stop
            </Button>
          ) : null}
        </div>
        <p role="status" aria-label="Test run status" className="sr-only">
          {announcement}
        </p>
        {screening ? <ScreeningRefusalPanel outcome={screening} onRetry={handleRun} /> : null}
        {ack ? (
          <div className="flex flex-col gap-1.5">
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
              {ack.inline ? (
                <Badge variant="outline" className="text-foreground">
                  From your unsaved edit
                </Badge>
              ) : null}
              <span>
                {ack.mode === 'dry-run' ? 'Assembled prompt' : 'Model output'} {'\u00b7'}{' '}
                <span className="text-foreground font-medium">{ack.provider}</span> {'/'}{' '}
                <span className="text-foreground font-medium font-mono">{ack.model}</span>
              </span>
              {result ? (
                <>
                  <span aria-hidden>{'\u00b7'}</span>
                  <span>
                    Score <span className="text-foreground font-medium tabular-nums">{formatPercent(result.score * 100)}</span>
                  </span>
                  <span aria-hidden>{'\u00b7'}</span>
                  <span>{formatDateTime(result.testedAt)}</span>
                  {result.inline ? (
                    <>
                      <span aria-hidden>{'\u00b7'}</span>
                      <span>Not saved to the template</span>
                    </>
                  ) : null}
                </>
              ) : null}
            </div>
            {ack.mode === 'dry-run' ? (
              <p className="text-muted-foreground text-xs">
                Dry run {'\u2014'} this is the prompt that would be sent, not model output. No generation was run.
              </p>
            ) : null}
            {ack.mode === 'stream' && !stream.content ? (
              // Queued: the ack landed, the first token has not. Skeleton
              // matching the output block (rule 10 — never a spinner here).
              <div data-testid="test-run-output-skeleton" aria-label="Waiting for the model's first tokens" className="flex flex-col gap-1.5">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-11/12" />
                <Skeleton className="h-4 w-3/5" />
              </div>
            ) : (
              <pre className="bg-muted/40 max-h-56 overflow-y-auto rounded-md border p-2 font-mono text-xs break-words whitespace-pre-wrap">
                {ack.mode === 'dry-run' ? ack.assembledPrompt : (result?.output ?? stream.content)}
              </pre>
            )}
          </div>
        ) : null}
        {ack?.mode === 'stream' && streamEnded && (shownFirstMs !== undefined || shownDurationMs !== undefined || shownTokens || serverMetrics) ? (
          <dl role="group" aria-label="Run metrics" className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {shownFirstMs !== undefined ? (
              <div className="flex gap-1">
                <dt>First token</dt>
                <dd className="text-foreground font-medium tabular-nums">{formatLatency(shownFirstMs)}</dd>
              </div>
            ) : null}
            {shownDurationMs !== undefined ? (
              <div className="flex gap-1">
                <dt>Duration</dt>
                <dd className="text-foreground font-medium tabular-nums">{formatLatency(shownDurationMs)}</dd>
              </div>
            ) : null}
            {shownTokens ? (
              <div className="flex gap-1">
                <dt>Tokens</dt>
                <dd className="text-foreground font-medium tabular-nums">
                  {formatNumber(shownTokens.total)} tokens ({formatNumber(shownTokens.input)} in, {formatNumber(shownTokens.output)} out)
                </dd>
              </div>
            ) : null}
            {serverMetrics?.costEstimate ? (
              <div className="flex gap-1">
                <dt>Cost (estimate)</dt>
                <dd className="text-foreground font-medium tabular-nums">{formatCostEstimate(serverMetrics.costEstimate)}</dd>
              </div>
            ) : null}
            {serverMetrics?.provider || serverMetrics?.model ? (
              <div className="flex gap-1">
                <dt>Served by</dt>
                <dd className="text-foreground font-medium">{[serverMetrics.provider, serverMetrics.model].filter(Boolean).join(' / ')}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        <Separator />
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Assign department</h3>
          <Button variant="outline" size="sm" className="self-start" onClick={() => setAssignOpen(true)}>
            <IconBuildingCommunity aria-hidden />
            Assign to department
          </Button>
        </div>
        <Separator />
        <div className="flex flex-col gap-2">
          <h3 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
            Usage analytics
            <span aria-hidden className="text-muted-foreground font-mono text-xs font-normal">
              GET analytics/usage
            </span>
          </h3>
          <dl className="flex flex-col gap-1.5">
            <StatRow label="Runs (30d)" loading={analytics.isPending}>
              {analytics.data ? formatNumber(runsInLast30Days(analytics.data.byDay)) : '\u2014'}
            </StatRow>
            <StatRow label="Total runs" loading={usageStats.isPending}>
              {usageStats.data ? formatNumber(usageStats.data.totalUsages) : '\u2014'}
            </StatRow>
            <StatRow label="Last used" loading={usageStats.isPending}>
              {usageStats.data?.lastUsedAt ? formatRelativeTime(usageStats.data.lastUsedAt) : 'Never'}
            </StatRow>
            <StatRow label="Last test score" loading={false}>
              {template.lastTestScore !== undefined ? formatPercent(template.lastTestScore * 100) : '\u2014'}
            </StatRow>
          </dl>
          <h4 className="text-muted-foreground flex flex-wrap items-baseline gap-x-2 text-xs font-medium">
            Recent runs
            <span aria-hidden className="font-mono font-normal">
              GET usage-records
            </span>
          </h4>
          {recentRuns.isPending ? (
            <Skeleton className="h-16 w-full" />
          ) : (recentRuns.data?.data.length ?? 0) === 0 ? (
            <p className="text-muted-foreground text-xs">No runs recorded yet.</p>
          ) : (
            <Table aria-label="Recent runs" className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>Version</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead>Latency</TableHead>
                  <TableHead>Tokens</TableHead>
                  <TableHead>Cost (estimate)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(recentRuns.data?.data ?? []).map((run) => (
                  <RecentRunRow key={run.id} run={run} />
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </CardContent>
      <AssignDepartmentDialog template={template} open={assignOpen} onOpenChange={setAssignOpen} />
    </Card>
  );
}
