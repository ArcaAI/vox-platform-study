'use client';

import { useId, useState } from 'react';
import { IconAlertTriangle, IconArrowBackUp, IconPlayerPlay } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { useApplyGuardModelSelection, useGuardModelSelection, useRestoreGuardModelSelection, useTestGuardModelSelection } from '../api/hooks';
import type { GuardModelCounts, GuardModelKindView, GuardModelMode, GuardModelTestResult, GuardModelVerdict } from '../api/types';
import { ControlErrorState } from './control-states';
import { GUARDRAIL_CHECK_OFF_LABEL, writeErrorMessage } from './guardrail-control-logic';
import {
  EMPTY_DRAFT,
  GUARD_KIND_LABEL,
  type ModelDraft,
  commonModelId,
  draftSelections,
  effectiveMode,
  errorCode,
  formatBytes,
  loadConfirmFrom,
  offChecks,
  selectionErrorMessage,
  selectionProblems,
  unionCandidates,
} from './models-logic';

const OUTCOME_LABEL: Record<GuardModelVerdict['outcome'], string> = { flag: 'Flag', pass: 'Pass', not_judged: 'Not judged' };

function ModelsSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      {[0, 1].map((row) => (
        <Skeleton key={row} className="h-40 w-full" />
      ))}
    </div>
  );
}

function Verdict({ verdict }: { verdict: GuardModelVerdict }) {
  return (
    <div className="flex flex-col">
      <span className={verdict.outcome === 'not_judged' ? 'text-muted-foreground font-medium' : 'font-medium'}>{OUTCOME_LABEL[verdict.outcome]}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{verdict.latencyMs} ms</span>
      {verdict.reason ? <span className="text-muted-foreground text-xs">{verdict.reason}</span> : null}
    </div>
  );
}

function Counts({ label, counts }: { label: string; counts: GuardModelCounts }) {
  return (
    <div role="group" aria-label={`${label} counts`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
      <span className="font-medium">{label}</span>
      <span>Caught {counts.caught}</span>
      <span>Missed {counts.missed}</span>
      <span>False flags {counts.falseFlags}</span>
      <span>Not judged {counts.notJudged}</span>
    </div>
  );
}

function TestResults({ result }: { result: GuardModelTestResult }) {
  return (
    <section aria-label="Test results" className="flex flex-col gap-4 rounded-md border p-4">
      {result.tasks.map((task) => (
        <div key={task.taskKey} className="flex flex-col gap-2">
          <h4 className="font-mono text-xs font-medium">{task.taskKey}</h4>
          <Counts label="Current" counts={task.summary.current} />
          <Counts label="Draft" counts={task.summary.draft} />
          <Table aria-label={`Verdicts for ${task.taskKey}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Case</TableHead>
                <TableHead>Expected</TableHead>
                <TableHead>Current</TableHead>
                <TableHead>Draft</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {task.cases.map((row) => (
                <TableRow key={`${row.source}-${row.caseId}`}>
                  <TableCell className="font-mono text-xs">
                    {row.caseId} <span className="text-muted-foreground">({row.source === 'builtin' ? 'built-in' : 'your sample'})</span>
                  </TableCell>
                  <TableCell>{row.expected ?? 'n/a'}</TableCell>
                  <TableCell>
                    <Verdict verdict={row.current} />
                  </TableCell>
                  <TableCell>
                    <Verdict verdict={row.draft} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ))}
    </section>
  );
}

function KindSection({ kind, draft, onDraft }: { kind: GuardModelKindView; draft: ModelDraft; onDraft: (next: ModelDraft) => void }) {
  const uid = useId();
  const label = GUARD_KIND_LABEL[kind.kind];
  const mode = effectiveMode(kind, draft);
  const setMode = (value: GuardModelMode) => onDraft({ ...draft, mode: { ...draft.mode, [kind.kind]: value } });

  return (
    <section aria-label={label} className="flex flex-col gap-4 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{label}</h3>
        <Badge variant="outline">Now: {kind.mode === 'single' ? 'one model for all tasks' : 'one model per task'}</Badge>
      </div>

      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">Mode for {label}</legend>
        {(
          [
            ['single', 'One model for all tasks'],
            ['per_task', 'One model per task'],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="flex items-center gap-2 text-sm">
            <input type="radio" name={`${uid}-mode`} checked={mode === value} onChange={() => setMode(value)} />
            {text}
          </label>
        ))}
      </fieldset>

      {mode === 'single' ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-all`} className="text-xs">
            Model for all {label} tasks
          </Label>
          <NativeSelect
            id={`${uid}-all`}
            value={draft.single[kind.kind] ?? commonModelId(kind)}
            onChange={(event) => onDraft({ ...draft, single: { ...draft.single, [kind.kind]: event.target.value } })}
          >
            {commonModelId(kind) === '' ? <NativeSelectOption value="">Tasks differ, choose one</NativeSelectOption> : null}
            {unionCandidates(kind).map((candidate) => (
              <NativeSelectOption key={candidate.modelId} value={candidate.modelId}>
                {candidate.slug}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      ) : null}

      <ul className="flex flex-col gap-3">
        {kind.tasks.map((task) => (
          <li key={task.taskKey} aria-label={task.taskKey} className="flex flex-col gap-2 border-t pt-3 first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-medium">{task.taskKey}</span>
              <span className="text-sm">{task.modelSlug ?? 'No model'}</span>
              <Badge variant="secondary">{task.residency}</Badge>
              {offChecks(task).map((id) => (
                <Badge key={id} variant="destructive">
                  <IconAlertTriangle aria-hidden />
                  {`${id}: ${GUARDRAIL_CHECK_OFF_LABEL}`}
                </Badge>
              ))}
            </div>
            <p className="text-muted-foreground text-xs">
              {task.tenantRowCount} tenant {task.tenantRowCount === 1 ? 'row' : 'rows'} for this task: reported only, not changed here.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              {mode === 'per_task' ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${uid}-${task.taskKey}`} className="text-xs">
                    Model for {task.taskKey}
                  </Label>
                  <NativeSelect
                    id={`${uid}-${task.taskKey}`}
                    value={draft.task[task.taskKey] ?? task.modelId ?? ''}
                    onChange={(event) => onDraft({ ...draft, task: { ...draft.task, [task.taskKey]: event.target.value } })}
                  >
                    {task.candidates.map((candidate) => (
                      <NativeSelectOption key={candidate.modelId} value={candidate.modelId}>
                        {candidate.slug}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}
              {kind.kind === 'nlp' ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${uid}-${task.taskKey}-threshold`} className="text-xs">
                    Threshold for {task.taskKey}
                  </Label>
                  <Input
                    id={`${uid}-${task.taskKey}-threshold`}
                    inputMode="decimal"
                    className="w-28"
                    placeholder={task.threshold === null ? 'default' : String(task.threshold)}
                    value={draft.threshold[task.taskKey] ?? ''}
                    onChange={(event) => onDraft({ ...draft, threshold: { ...draft.threshold, [task.taskKey]: event.target.value } })}
                  />
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * TASK-1161 — Models: which model runs each guard task. Platform-only, by kind. The mode shown is what the
 * gateway derives from the rows; this screen keeps only an unsaved draft, so it can never disagree with
 * what runs. A test saves nothing; a non-resident draft needs a confirm before it is loaded.
 */
export function ModelsTab() {
  const uid = useId();
  const selection = useGuardModelSelection();
  const test = useTestGuardModelSelection();
  const apply = useApplyGuardModelSelection();
  const restore = useRestoreGuardModelSelection();
  const [draft, setDraft] = useState<ModelDraft>(EMPTY_DRAFT);
  const [samples, setSamples] = useState('');
  const [includeBuiltIn, setIncludeBuiltIn] = useState(true);
  const [tested, setTested] = useState<{ key: string; hash: string } | null>(null);
  const [reason, setReason] = useState('');
  const [untestedOk, setUntestedOk] = useState(false);

  if (selection.isPending) return <ModelsSkeleton />;
  if (selection.isError) return <ControlErrorState error={selection.error} onRetry={() => void selection.refetch()} />;

  const view = selection.data;
  const selections = draftSelections(view.kinds, draft);
  const problems = selectionProblems(view.kinds, selections);
  const key = JSON.stringify(selections);
  const isTested = tested?.key === key;
  const sampleList = samples
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const loadConfirm = loadConfirmFrom(test.error);
  const otherTestError = test.error && !loadConfirm ? test.error : null;
  const canTest = selections.length > 0 && problems.length === 0 && (includeBuiltIn || sampleList.length > 0) && !test.isPending;
  const canApply = selections.length > 0 && problems.length === 0 && reason.trim() !== '' && (isTested || untestedOk) && !apply.isPending;

  function runTest(confirmLoad: boolean) {
    test.mutate(
      { selections, samples: sampleList, includeBuiltIn, ...(confirmLoad ? { confirmLoad: true } : {}) },
      { onSuccess: (result) => setTested({ key, hash: result.draftHash }) },
    );
  }

  function runApply() {
    apply.mutate(
      { selections, reason: reason.trim(), ...(isTested && tested ? { draftHash: tested.hash } : { confirmUntested: true }) },
      {
        onSuccess: () => {
          toast.success('Guard model selection applied');
          setDraft(EMPTY_DRAFT);
          setTested(null);
          setUntestedOk(false);
          setReason('');
          test.reset();
        },
        onError: (error) => {
          if (errorCode(error) === 'GUARD_SELECTION_UNTESTED') setTested(null);
          toast.error(selectionErrorMessage(error));
        },
      },
    );
  }

  function runRestore() {
    restore.mutate(reason.trim(), {
      onSuccess: () => {
        toast.success('Previous guard model selection restored');
        setDraft(EMPTY_DRAFT);
        setTested(null);
        setReason('');
        test.reset();
      },
      onError: (error) => toast.error(writeErrorMessage(error)),
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {view.kinds.map((kind) => (
        <KindSection key={kind.kind} kind={kind} draft={draft} onDraft={setDraft} />
      ))}

      {problems.length > 0 ? (
        <Alert variant="destructive" role="alert">
          <IconAlertTriangle aria-hidden />
          <AlertTitle>That model cannot serve every task</AlertTitle>
          <AlertDescription>
            {problems.map((problem) => (
              <p key={problem}>{problem}</p>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}

      <section aria-labelledby={`${uid}-test`} className="flex flex-col gap-4 rounded-md border p-4">
        <div>
          <h3 id={`${uid}-test`} className="text-sm font-medium">
            Test the draft
          </h3>
          <p className="text-muted-foreground text-xs">
            Runs your samples and the built-in set on the current and draft models. Saves nothing; live routing is unchanged.
          </p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-samples`} className="text-xs">
            Your samples (one per line)
          </Label>
          <Textarea id={`${uid}-samples`} rows={4} value={samples} onChange={(event) => setSamples(event.target.value)} />
          <p className="text-muted-foreground text-xs">Synthetic text only, never real patient data.</p>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox id={`${uid}-builtin`} checked={includeBuiltIn} onCheckedChange={(checked) => setIncludeBuiltIn(checked === true)} />
          <Label htmlFor={`${uid}-builtin`} className="text-xs">
            Include the built-in set
          </Label>
        </div>
        <div className="flex justify-end">
          <Button type="button" size="sm" disabled={!canTest} onClick={() => runTest(false)}>
            {test.isPending ? <Spinner /> : <IconPlayerPlay aria-hidden />}
            Run test
          </Button>
        </div>

        {loadConfirm ? (
          <div role="alertdialog" aria-labelledby={`${uid}-load`} className="border-destructive/50 flex flex-col gap-2 rounded-md border p-3 text-sm">
            <h4 id={`${uid}-load`} className="font-medium">
              Load a model to test it
            </h4>
            {loadConfirm.models.map((model) => (
              <p key={model.modelSlug}>
                <span className="font-mono">{model.modelSlug}</span> is not loaded. Size {formatBytes(model.sizeBytes)}; capacity left{' '}
                {formatBytes(model.capacityLeftBytes)}.
              </p>
            ))}
            <p>
              Loading puts it on the shared GPU. During a live consultation that can slow live guarding or push other work off the GPU. It is dropped
              once no test has used it for a short while, and a live or pinned model is never unloaded to make room.
            </p>
            <div className="flex gap-2">
              <Button type="button" size="sm" onClick={() => runTest(true)}>
                Load and test
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => test.reset()}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}

        {otherTestError ? (
          <Alert variant="destructive" role="alert">
            <IconAlertTriangle aria-hidden />
            <AlertTitle>The test could not run</AlertTitle>
            <AlertDescription>{selectionErrorMessage(otherTestError)}</AlertDescription>
          </Alert>
        ) : null}

        {test.data && isTested ? <TestResults result={test.data} /> : null}
      </section>

      <section aria-labelledby={`${uid}-apply`} className="flex flex-col gap-3 rounded-md border p-4">
        <h3 id={`${uid}-apply`} className="text-sm font-medium">
          Apply or restore
        </h3>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-reason`} className="text-xs">
            Reason
          </Label>
          <Input id={`${uid}-reason`} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        {selections.length > 0 && !isTested ? (
          <Alert>
            <IconAlertTriangle aria-hidden />
            <AlertTitle>This draft has not been tested</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <span>It was not tested, or it changed since its test. You can still apply it.</span>
              <span className="flex items-center gap-2">
                <Checkbox id={`${uid}-untested`} checked={untestedOk} onCheckedChange={(checked) => setUntestedOk(checked === true)} />
                <Label htmlFor={`${uid}-untested`} className="text-xs">
                  Apply without a test
                </Label>
              </span>
            </AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!view.restorable || reason.trim() === '' || restore.isPending}
            onClick={runRestore}
          >
            {restore.isPending ? <Spinner /> : <IconArrowBackUp aria-hidden />}
            Restore previous selection
          </Button>
          <Button type="button" size="sm" disabled={!canApply} onClick={runApply}>
            {apply.isPending ? <Spinner /> : null}
            Apply
          </Button>
        </div>
      </section>
    </div>
  );
}
