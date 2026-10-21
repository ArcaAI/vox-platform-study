'use client';
/**
 * TASK-890 §3.8 — the draft-agent test bench: `POST admin/agents/:id/test` (dry by default) +
 * `:id/test/finalize`. A dry run assembles and returns the exact prompts and the resolved
 * `{provider, model, fundingTier}` WITHOUT generating anything or spending a token; a live run
 * streams through the same `text-generations/tasks/:id/stream` transport the prompt-template test
 * bench uses (`useTaskStream`) and finalizes server-side by `taskId`, which is what actually
 * writes the `generate.stream` usage row with `trigger: AGENT_TEST`. Only DRAFT/VALIDATED agents
 * reach this panel — a PUBLISHED row is INVOKED (`published-test-panel.tsx`), not tested.
 *
 * TASK-1080 C1 — Stop cancels the TEXT task (not only the local reader) (#7); the model's
 * reasoning and its finish reason are shown (#7); a refused or blocked run stays on screen with a
 * Retry instead of a toast (#8); start and finish are announced politely (#27); a provider + model
 * override can be tried without editing the draft (#28); and why Run is unavailable, or what a
 * live run costs, is always visible (#29).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { IconPlayerPlay, IconPlayerStop } from '@tabler/icons-react';
import { Badge, Button, Field, FieldContent, FieldDescription, FieldLabel, Input, Label, Skeleton, Spinner, Switch, Textarea } from '@arcaai/ui';
import { GatewayError } from '@/shared/api';
import { GuardrailNoticeBanner } from '@/shared/guardrail';
import { useTaskStream } from '@/shared/streams';
import { cancelTextTask, useFinalizeAgentTest, useTestAgent } from '../api';
import type { Agent, AgentFinding, AgentTestAck, AgentTestResult } from '../api';
import { contextWindowCopy } from '../lib/test-error-copy';
import { describeTestFailure, type TestFailure } from '../lib/test-failure';
import { JsonField } from './json-field';
import { RunSummary, withServerMetrics } from './run-summary';
import { TestFailurePanel } from './test-failure-panel';

export interface DraftTestPanelProps {
  agent: Agent;
}

/** A blocking 400 carries the SAME findings the ack does — render it the same way rather than as a toast-only failure. */
function findingsFromError(error: unknown): AgentFinding[] | null {
  if (!(error instanceof GatewayError)) return null;
  const body = error.details as { findings?: unknown } | undefined;
  const findings = Array.isArray(body?.findings) ? (body.findings as AgentFinding[]).filter((finding) => typeof finding?.code === 'string') : [];
  return findings.length ? findings : null;
}

export function DraftTestPanel({ agent }: DraftTestPanelProps) {
  const ids = useId();
  const [inputText, setInputText] = useState('');
  const [variables, setVariables] = useState<Record<string, unknown> | null>(null);
  const [context, setContext] = useState<Record<string, unknown> | null>(null);
  const [jsonValid, setJsonValid] = useState({ variables: true, context: true });
  const [overrideProvider, setOverrideProvider] = useState('');
  const [overrideModel, setOverrideModel] = useState('');
  const [dryRun, setDryRun] = useState(true);
  const [ack, setAck] = useState<AgentTestAck | null>(null);
  const [findings, setFindings] = useState<AgentFinding[] | null>(null);
  const [failure, setFailure] = useState<TestFailure | null>(null);
  const [result, setResult] = useState<AgentTestResult | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const runTest = useTestAgent();
  const finalize = useFinalizeAgentTest();
  const stream = useTaskStream(taskId);
  const finalizedRef = useRef<string | null>(null);
  const notifiedRef = useRef<string | null>(null);
  const startedAt = useRef<number>(0);
  const [latency, setLatency] = useState<{ firstMs: number | null; totalMs: number | null }>({ firstMs: null, totalMs: null });

  useEffect(() => {
    if (!taskId || stopped || stream.status !== 'done' || finalizedRef.current === taskId) return;
    finalizedRef.current = taskId;
    finalize.mutate(
      { id: agent.id, body: { taskId } },
      {
        onSuccess: setResult,
        onError: () =>
          setFailure({ kind: 'message', title: 'The run finished, but its record could not be read back', detail: 'The output above is complete; its token count and served model are missing. Run again to get them.' }),
      },
    );
  }, [taskId, stopped, stream.status, agent.id, finalize]);

  // A stream that fails part-way is a failure the author must be able to read and retry (#8).
  useEffect(() => {
    if (!taskId || (stream.status !== 'failed' && stream.status !== 'error') || notifiedRef.current === taskId) return;
    notifiedRef.current = taskId;
    setFailure({ kind: 'message', title: 'The generation failed part-way', detail: contextWindowCopy(stream.error) ?? stream.error ?? 'The stream was interrupted.' });
    setAnnouncement('The run failed.');
  }, [taskId, stream.status, stream.error]);

  // Latency is measured here (the stream carries none): to the first streamed character, and to the end.
  useEffect(() => {
    if (!taskId || !startedAt.current) return;
    const elapsed = Math.round(performance.now() - startedAt.current);
    if (stream.content && latency.firstMs === null) setLatency((previous) => ({ ...previous, firstMs: elapsed }));
    if ((stream.status === 'done' || stream.status === 'failed' || stream.status === 'error') && latency.totalMs === null) {
      setLatency((previous) => ({ ...previous, totalMs: elapsed }));
      if (stream.status === 'done') setAnnouncement(`Finished in ${(elapsed / 1000).toFixed(1)} seconds.`);
    }
  }, [taskId, stream.content, stream.status, latency.firstMs, latency.totalMs]);

  const streaming = !!taskId && !stopped && (stream.status === 'connecting' || stream.status === 'streaming');
  const running = runTest.isPending || streaming || finalize.isPending;
  const halfOverride = (overrideProvider.trim() === '') !== (overrideModel.trim() === '');
  const disabledReason = !jsonValid.context
    ? 'Fix the context JSON first.'
    : !jsonValid.variables
      ? 'Fix the prompt values JSON first.'
      : halfOverride
        ? 'A model override needs both a provider and a model id.'
        : null;

  function run() {
    setAck(null);
    setFindings(null);
    setFailure(null);
    setResult(null);
    setTaskId(null);
    setStopped(false);
    setLatency({ firstMs: null, totalMs: null });
    setAnnouncement(dryRun ? 'Assembling the prompt.' : 'Running the draft.');
    startedAt.current = performance.now();
    finalize.reset();
    const override = overrideProvider.trim() && overrideModel.trim() ? { provider: overrideProvider.trim(), model: overrideModel.trim() } : {};
    runTest.mutate(
      { id: agent.id, body: { input: { text: inputText }, ...(variables ? { variables } : {}), ...(context ? { context } : {}), ...override, dryRun } },
      {
        onSuccess: (received) => {
          setAck(received);
          if (received.findings.length) setFindings(received.findings);
          if (received.mode === 'stream' && received.taskId) setTaskId(received.taskId);
          else setAnnouncement('The prompt is assembled.');
        },
        onError: (error) => {
          const blocking = findingsFromError(error);
          if (blocking) {
            setFindings(blocking);
            setAnnouncement('The draft cannot run yet: see the findings.');
            return;
          }
          setFailure(describeTestFailure(error));
          setAnnouncement('The run failed.');
        },
      },
    );
  }

  /** #7 — stop reading AND cancel the generation, so the model stops spending tokens. */
  function stop() {
    stream.close();
    setStopped(true);
    setLatency((previous) => ({ ...previous, totalMs: Math.round(performance.now() - startedAt.current) }));
    setAnnouncement('Stopped.');
    if (taskId) {
      cancelTextTask(taskId).catch(() =>
        setFailure({ kind: 'message', title: 'The generation may still be running', detail: 'Reading stopped, but the cancel request did not go through. Tokens already generated are billed.' }),
      );
    }
  }

  const usage = result?.usage
    ? { promptTokens: result.usage.promptTokens, completionTokens: result.usage.completionTokens }
    : stream.usage
      ? { promptTokens: stream.usage.prompt_tokens, completionTokens: stream.usage.completion_tokens }
      : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <FieldLabel htmlFor="draft-test-input">Input text</FieldLabel>
        <Textarea id="draft-test-input" rows={4} value={inputText} onChange={(event) => setInputText(event.target.value)} />
      </div>
      {/* TASK-1036 W2 — the input text is what a tenant tests with; the JSON overrides are for
          whoever needs to reproduce a specific consultation, so they start collapsed. */}
      <details className="rounded-md border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">More test inputs</summary>
        <div className="flex flex-col gap-3 pt-3">
          <JsonField
            label="Context"
            description="Optional consultation context as JSON, checked against the agent's context schema when it has one."
            value={context}
            onChange={setContext}
            onValidityChange={(valid) => setJsonValid((previous) => ({ ...previous, context: valid }))}
            rows={4}
          />
          <JsonField
            label="Prompt values"
            description="Optional values for the prompt's placeholders as JSON. They replace the agent's own values for this run."
            value={variables}
            onChange={setVariables}
            onValidityChange={(valid) => setJsonValid((previous) => ({ ...previous, variables: valid }))}
            rows={4}
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">Try with another model</legend>
            <p className="text-muted-foreground text-xs">Optional. Runs this draft on a different provider and model for this test only; the draft keeps its own model.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${ids}-provider`}>Override provider</Label>
                <Input id={`${ids}-provider`} placeholder="e.g. lm-studio" value={overrideProvider} onChange={(event) => setOverrideProvider(event.target.value)} />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${ids}-model`}>Override model id</Label>
                <Input id={`${ids}-model`} placeholder="the provider's own model id" value={overrideModel} onChange={(event) => setOverrideModel(event.target.value)} />
              </div>
            </div>
          </fieldset>
        </div>
      </details>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="draft-test-dry-run">Dry run</FieldLabel>
          <FieldDescription>
            {dryRun ? 'Assembles the prompt only — nothing is generated, nothing is billed.' : "This run counts against the tenant's monthly LLM token allowance and is billed like any call."}
          </FieldDescription>
        </FieldContent>
        <Switch id="draft-test-dry-run" checked={dryRun} onCheckedChange={setDryRun} disabled={running} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {streaming ? (
          <Button type="button" variant="outline" onClick={stop}>
            <IconPlayerStop aria-hidden className="size-4" />
            Stop
          </Button>
        ) : (
          <Button type="button" disabled={running || !!disabledReason} aria-describedby={disabledReason ? `${ids}-reason` : undefined} onClick={run}>
            {running ? <Spinner /> : <IconPlayerPlay aria-hidden className="size-4" />}
            Run
          </Button>
        )}
        {disabledReason && !running ? (
          <span id={`${ids}-reason`} className="text-muted-foreground text-xs">
            {disabledReason}
          </span>
        ) : null}
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {failure ? <TestFailurePanel failure={failure} onRetry={running ? undefined : run} /> : null}
      {findings?.length ? (
        <ul className="flex flex-col gap-1" aria-label="Findings">
          {findings.map((finding, index) => (
            <li key={`${finding.path}-${index}`} className="flex flex-wrap items-start gap-2 text-sm">
              <Badge variant={finding.severity === 'ERROR' ? 'destructive' : 'secondary'}>{finding.severity === 'ERROR' ? 'Must fix' : 'Warning'}</Badge>
              <span>{finding.message}</span>
              {/* The code is what support asks for; it stays, small, after the message. */}
              <span className="text-muted-foreground font-mono text-xs">{finding.code}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {ack ? (
        <div className="flex flex-col gap-2">
          {ack.assembledSystemPrompt ? (
            <section aria-labelledby={`${ids}-system`}>
              <h4 id={`${ids}-system`} className="text-sm font-medium">
                Assembled system prompt
              </h4>
              <pre tabIndex={0} aria-labelledby={`${ids}-system`} className="bg-muted max-h-48 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">
                {ack.assembledSystemPrompt}
              </pre>
            </section>
          ) : null}
          <section aria-labelledby={`${ids}-user`}>
            <h4 id={`${ids}-user`} className="text-sm font-medium">
              Assembled user prompt
            </h4>
            <pre tabIndex={0} aria-labelledby={`${ids}-user`} className="bg-muted max-h-48 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">
              {ack.assembledUserPrompt || '—'}
            </pre>
          </section>
          <p className="text-muted-foreground text-xs">
            Resolved:{' '}
            <span className="font-mono">
              {ack.resolved.provider}/{ack.resolved.model}
            </span>{' '}
            · {ack.resolved.fundingTier} funding{ack.resolved.source === 'override' ? ' · override for this test' : ''}
          </p>
          {ack.composition ? (
            <p className="text-muted-foreground text-xs">
              Fragments — selected: <span className="font-mono">{ack.composition.selected.join(', ') || '—'}</span>
              {ack.composition.excluded.length ? (
                <>
                  {' '}
                  · excluded:{' '}
                  <span className="font-mono">{ack.composition.excluded.map((excluded) => `${excluded.key} (${excluded.reason})`).join(', ')}</span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}
      {stream.reasoning ? (
        <details className="rounded-md border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">Model reasoning</summary>
          <pre tabIndex={0} aria-label="Model reasoning" className="bg-muted mt-2 max-h-48 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">
            {stream.reasoning}
          </pre>
        </details>
      ) : null}
      {streaming && !stream.content ? <Skeleton className="h-16 w-full" /> : null}
      {stream.content ? (
        <section aria-labelledby={`${ids}-output`}>
          <h4 id={`${ids}-output`} className="text-sm font-medium">
            Output{stopped ? ' (stopped)' : ''}
          </h4>
          <pre tabIndex={0} aria-labelledby={`${ids}-output`} className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">
            {stream.content}
          </pre>
        </section>
      ) : null}
      {stream.guardrailNotices.length > 0 ? <GuardrailNoticeBanner notices={stream.guardrailNotices} /> : null}
      {result || latency.totalMs !== null ? (
        <RunSummary
          facts={withServerMetrics(
            {
              firstMs: latency.firstMs,
              totalMs: latency.totalMs,
              promptTokens: usage?.promptTokens ?? null,
              completionTokens: usage?.completionTokens ?? null,
              provider: result?.provider ?? null,
              model: result?.model ?? null,
              versionNumber: agent.versionNumber,
              finishReason: stream.finishReason,
            },
            result?.runMetrics,
          )}
        />
      ) : null}
    </div>
  );
}
