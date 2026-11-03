'use client';

/**
 * TASK-1114 OD-5 — the Live test of a TEXT_GENERATION agent in the Agent Studio. The input is the
 * live version's own contract (`planInvocation`: message, prompt values, context — as the drawer's
 * published bench had it); the call is a TEST agent run (`startLiveRun`), so the inspector follows
 * its admin trace, and the text streams in from that trace's `output.text.delta` events. The final
 * output is the run's result read; with an authored output schema it is the structured view.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconShieldCheck } from '@tabler/icons-react';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import type { RunTrace } from '@/shared/run-inspector';
import type { Agent } from '../../api';
import { blankPromptValues, buildInvocationBody, planInvocation, valueKey } from '../../lib/invocation-body';
import { isPreSummaryAgent, recordsStateAllergy } from '../../lib/pre-summary';
import { describeTestFailure, type TestFailure } from '../../lib/test-failure';
import { JsonField } from '../json-field';
import { StructuredOutputView, type LiveRunOutcome, type TaskTestPanelProps } from '../task-panels';
import { TestFailurePanel } from '../test-failure-panel';
import type { StudioRunBridge } from './bridge';

export interface LiveTextPanelProps {
  /** The ACTIVE version — the only one the business plane serves. */
  agent: Agent;
  studio: StudioRunBridge;
  startLiveRun: TaskTestPanelProps['startLiveRun'];
  /** The current live run's trace (the text streams from it). */
  trace: RunTrace | null;
}

function streamedTextOf(trace: RunTrace | null): string {
  if (!trace) return '';
  let text = '';
  for (const event of trace.events) {
    if (event.type !== 'output.text.delta') continue;
    const data = event.data as { field?: unknown; text?: unknown } | null;
    if (data && (data.field === undefined || data.field === 'text') && typeof data.text === 'string') text += data.text;
  }
  return text;
}

function outputText(output: unknown): string | null {
  if (output === null || output === undefined) return null;
  if (typeof output === 'object' && typeof (output as { text?: unknown }).text === 'string') return (output as { text: string }).text;
  return typeof output === 'string' ? output : JSON.stringify(output, null, 2);
}

export function LiveTextPanel({ agent, studio, startLiveRun, trace }: LiveTextPanelProps) {
  const ids = useId();
  const plan = useMemo(() => planInvocation(agent), [agent]);
  // TASK-1091 — a pre-summary agent's output is allergy-guarded on the run path; the console only labels it.
  const preSummary = isPreSummaryAgent(agent);
  const [text, setText] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [context, setContext] = useState<Record<string, unknown> | null>(null);
  const [contextValid, setContextValid] = useState(true);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<LiveRunOutcome | null>(null);
  const [failure, setFailure] = useState<TestFailure | null>(null);
  // The required values the form left empty when the last run was sent — named if that run fails.
  const [blanks, setBlanks] = useState<string[]>([]);
  const [allergiesChecked, setAllergiesChecked] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const lastBody = useRef<Record<string, unknown> | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const fields = [
    ...plan.variableNames.map((name) => ({ key: valueKey('variable', name), label: name, hint: 'Prompt value' })),
    ...plan.contextPaths.map((path) => ({ key: valueKey('context', path), label: plan.contextLabels[path] ?? `context.${path}`, hint: 'Consultation context the prompt reads' })),
    ...plan.inputFields.map((name) => ({ key: valueKey('input', name), label: name, hint: 'Input field' })),
  ];
  const anyValue = Object.values(values).some((value) => value.trim()) || !!context;
  const disabledReason = !contextValid
    ? 'Fix the context JSON first.'
    : plan.textField && !text.trim() && !anyValue
      ? 'Enter a message to run.'
      : !plan.textField && !anyValue
        ? 'Fill in at least one value to run.'
        : null;

  async function run(replay?: Record<string, unknown>) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const body = replay ?? buildInvocationBody(plan, { text, values, context });
    lastBody.current = body;
    setBlanks(replay ? blanks : blankPromptValues(plan, { values, context }));
    setOutcome(null);
    setFailure(null);
    setAllergiesChecked(false);
    setRunning(true);
    try {
      const settled = await startLiveRun(body, current.signal);
      if (controller.current === current) {
        setOutcome(settled);
        setAllergiesChecked(preSummary && settled.status === 'COMPLETED' && recordsStateAllergy(body));
      }
    } catch (error) {
      if (controller.current === current) setFailure(describeTestFailure(error));
    } finally {
      // A settled run has nothing left to cancel: a later abort (unmount, the next run) must not post one.
      if (controller.current === current) {
        controller.current = null;
        setRunning(false);
      }
    }
  }

  function stop() {
    controller.current?.abort();
  }

  const { registerRun, registerStop, registerRerun, onRunningChange } = studio;
  useEffect(() => {
    registerRun(running || disabledReason ? null : () => void run());
    registerStop(running ? () => stop() : null);
    registerRerun(running || !lastBody.current ? null : () => void run(lastBody.current ?? undefined));
  });
  useEffect(() => {
    onRunningChange(running);
  }, [running, onRunningChange]);

  // A run that failed settles as an outcome, a call the gateway refused as a thrown failure (which
  // already lists the values the gateway names): one panel for both.
  const shownFailure = failure ?? (outcome?.status === 'FAILED' ? failedRun(outcome, blanks) : null);

  const streamed = streamedTextOf(trace);
  const shown = outcomeText(outcome) ?? streamed;
  // A pre-summary streams line by line: its output space is reserved up front so lines never jump the layout.
  const reserveOutput = preSummary && running;

  return (
    <div className="flex flex-col gap-3">
      {plan.textField ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-text`}>Message</Label>
          <Textarea id={`${ids}-text`} rows={5} value={text} onChange={(event) => setText(event.target.value)} />
        </div>
      ) : null}
      {fields.length ? (
        <fieldset className="flex flex-col gap-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Prompt values</legend>
          <p className="text-muted-foreground text-xs">The live version&apos;s prompt reads these. Leave one empty to see what the agent says is missing.</p>
          {fields.map((entry) => (
            <div key={entry.key} className="flex flex-col gap-1">
              <Label htmlFor={`${ids}-${entry.key}`} className="font-mono text-xs">
                {entry.label}
              </Label>
              <Input
                id={`${ids}-${entry.key}`}
                aria-describedby={`${ids}-${entry.key}-hint`}
                value={values[entry.key] ?? ''}
                onChange={(event) => setValues((previous) => ({ ...previous, [entry.key]: event.target.value }))}
              />
              <span id={`${ids}-${entry.key}-hint`} className="text-muted-foreground text-xs">
                {entry.hint}
              </span>
            </div>
          ))}
        </fieldset>
      ) : null}
      <details className="rounded-md border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">More test inputs</summary>
        <div className="pt-3">
          <JsonField
            label="Context"
            description="Optional consultation context as JSON, checked against the agent's context schema. The values above are written over it."
            value={context}
            onChange={setContext}
            onValidityChange={setContextValid}
            rows={4}
          />
        </div>
      </details>
      {disabledReason && !running ? <p className="text-muted-foreground text-xs">{disabledReason}</p> : null}

      {shownFailure ? <TestFailurePanel failure={shownFailure} onRetry={running ? undefined : () => void run(lastBody.current ?? undefined)} /> : null}
      {running && !shown && !reserveOutput ? <Skeleton className="h-16 w-full" /> : null}
      {shown || reserveOutput ? (
        <section aria-labelledby={`${ids}-output`} aria-busy={running} className={preSummary ? 'flex min-h-40 flex-col gap-1' : 'flex flex-col gap-1'}>
          <h3 id={`${ids}-output`} className="text-sm font-medium">
            Output{outcome?.status === 'CANCELLED' ? ' (stopped)' : ''}
          </h3>
          {agent.outputSchema ? (
            <StructuredOutputView output={outcome?.output ?? shown} outputSchema={agent.outputSchema} streaming={running} />
          ) : (
            <pre tabIndex={0} aria-labelledby={`${ids}-output`} className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">
              {shown}
            </pre>
          )}
          {allergiesChecked ? (
            <p className="text-muted-foreground flex items-center gap-1 text-xs">
              <IconShieldCheck aria-hidden className="size-4" />
              Allergies checked against prior records
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function outcomeText(outcome: LiveRunOutcome | null): string | null {
  return outcome ? outputText(outcome.output) : null;
}

/** The run settled FAILED: its code and message, and the prompt values the form left empty (the usual cause of INPUT_INVALID). */
function failedRun(outcome: LiveRunOutcome, blanks: string[]): TestFailure {
  const detail = outcome.error ? `${outcome.error.message} (${outcome.error.code})` : 'The run ended without a result, and the gateway did not say why.';
  // Only an input refusal (or an unexplained failure) can be down to empty values; a safety block cannot.
  if (blanks.length === 0 || (outcome.error && outcome.error.code !== 'INPUT_INVALID')) return { kind: 'message', title: 'The run failed', detail };
  return { kind: 'problems', title: 'The run failed', detail: `${detail} These prompt values were left empty:`, items: blanks };
}
