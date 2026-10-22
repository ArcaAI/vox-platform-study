'use client';

/**
 * TASK-1080 C1 — test the LIVE version of an agent, whatever its task.
 *
 * Every lane here is the business plane (`/agents/{slug}/…`) a real caller uses, so a test is a
 * real, billed call that resolves the slug's ACTIVE version — exactly what an integration will get:
 *
 * | Task | Route | What is shown |
 * |---|---|---|
 * | Text generation | `invocations?mode=stream` (default) or `?mode=blocking` | streamed text, reasoning, finish reason; blocking adds provider/model, tokens and the served version id |
 * | Named entities | `invocations` (blocking — a NER agent refuses `mode=stream`) | the entity table |
 * | Text-to-speech | `speech` | a player for the synthesised audio |
 * | Speech-to-text | `media` upload → `transcriptions` → the job | the transcript, polled until done |
 *
 * The body is built from the agent's own contract (`lib/invocation-body.ts`, #1), every failure is
 * kept on screen with a Retry (#5/#8), and progress is announced politely — start and finish, never
 * each token (#27). The browser runs no model: these are HTTP calls, and a model the agent names is
 * loaded (or not) by the platform exactly as for any caller.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconPlayerPlay, IconPlayerStop, IconShieldCheck } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { parseRunMetrics, type RunMetrics } from '@/shared/run-metrics';
import { GuardrailNoticeBanner, mergeGuardrailNotices, toGuardrailNotice, toGuardrailNotices, type GuardrailNotice } from '@/shared/guardrail';
import {
  TERMINAL_TRANSCRIPTION_STATUSES,
  cancelAgentTranscriptionJob,
  invokeAgent,
  openAgentInvocationStream,
  startAgentTranscription,
  synthesizeAgentSpeech,
  uploadAgentTestMedia,
  useAgentTranscriptionJob,
  type Agent,
  type AgentNerEntity,
} from '../api';
import { buildInvocationBody, planInvocation, valueKey } from '../lib/invocation-body';
import { isPreSummaryAgent, recordsStateAllergy } from '../lib/pre-summary';
import { readSseFrames } from '../lib/sse-frames';
import { contextWindowCopy } from '../lib/test-error-copy';
import { describeTestFailure, type TestFailure } from '../lib/test-failure';
import { JsonField } from './json-field';
import { RunSummary, withServerMetrics, type RunSummaryFacts } from './run-summary';
import { TestFailurePanel } from './test-failure-panel';

export interface PublishedTestPanelProps {
  /** The ACTIVE published version — the only one the business plane serves. */
  agent: Agent;
}

/** The note every lane carries: a test of a live agent is a real call (#29). */
function BillingNote({ agent }: { agent: Agent }) {
  return (
    <p className="text-muted-foreground text-xs">
      Runs the live version, v{agent.versionNumber}, exactly as an integration would call it. The run is billed to the tenant like any real call.
    </p>
  );
}

/** One polite live region per panel: start and finish are announced, streamed tokens are not (#27). */
function LiveStatus({ message }: { message: string }) {
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {message}
    </p>
  );
}

function RunControls({
  running,
  disabledReason,
  onRun,
  onStop,
  reasonId,
}: {
  running: boolean;
  disabledReason: string | null;
  onRun: () => void;
  onStop: () => void;
  reasonId: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {running ? (
        <Button type="button" variant="outline" onClick={onStop}>
          <IconPlayerStop aria-hidden className="size-4" />
          Stop
        </Button>
      ) : (
        <Button type="button" disabled={!!disabledReason} aria-describedby={disabledReason ? reasonId : undefined} onClick={onRun}>
          <IconPlayerPlay aria-hidden className="size-4" />
          Run
        </Button>
      )}
      {running ? <Spinner aria-hidden /> : null}
      {!running && disabledReason ? (
        <span id={reasonId} className="text-muted-foreground text-xs">
          {disabledReason}
        </span>
      ) : null}
    </div>
  );
}

function OutputBlock({
  id,
  title,
  children,
  busy,
  className,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
  busy?: boolean;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} aria-busy={busy} className={className ? `flex flex-col gap-1 ${className}` : 'flex flex-col gap-1'}>
      <h4 id={id} className="text-sm font-medium">
        {title}
      </h4>
      {children}
    </section>
  );
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException ? error.name === 'AbortError' : error instanceof Error && error.name === 'AbortError';
}

function parseJson(data: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A frame's payload: TEXT relays `{ content }`, an older relay wraps it as `{ type, content, data }`. */
function field(frame: Record<string, unknown> | null, key: string): unknown {
  if (!frame) return undefined;
  if (frame[key] !== undefined) return frame[key];
  const data = frame.data;
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------------------------
// Text generation + named entities — `POST agents/{slug}/invocations`
// ---------------------------------------------------------------------------------------------

function InvocationTest({ agent }: { agent: Agent }) {
  const ids = useId();
  const isText = agent.task === 'TEXT_GENERATION';
  // TASK-1091 — a pre-summary streams guarded line by line: reserve its space, mark it busy, announce once.
  const preSummary = isText && isPreSummaryAgent(agent);
  const plan = useMemo(() => planInvocation(agent), [agent]);
  const [text, setText] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [context, setContext] = useState<Record<string, unknown> | null>(null);
  const [contextValid, setContextValid] = useState(true);
  const [stream, setStream] = useState(true);

  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [reasoning, setReasoning] = useState('');
  const [entities, setEntities] = useState<AgentNerEntity[] | null>(null);
  const [facts, setFacts] = useState<RunSummaryFacts | null>(null);
  const [notices, setNotices] = useState<readonly GuardrailNotice[]>([]);
  const [failure, setFailure] = useState<TestFailure | null>(null);
  const [status, setStatus] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [allergiesChecked, setAllergiesChecked] = useState(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const fields = [
    ...plan.variableNames.map((name) => ({ key: valueKey('variable', name), label: name, hint: 'Prompt value' })),
    ...plan.contextPaths.map((path) => ({
      key: valueKey('context', path),
      label: plan.contextLabels[path] ?? `context.${path}`,
      hint: 'Consultation context the prompt reads',
    })),
    ...plan.inputFields.map((name) => ({ key: valueKey('input', name), label: name, hint: 'Input field' })),
  ];
  const anyValue = Object.values(values).some((value) => value.trim()) || !!context;
  const disabledReason = !contextValid
    ? 'Fix the context JSON first.'
    : plan.textField && !text.trim() && !anyValue
      ? `Enter ${isText ? 'a message' : 'some text'} to run.`
      : !plan.textField && !anyValue
        ? 'Fill in at least one value to run.'
        : null;

  function reset() {
    setOutput(null);
    setReasoning('');
    setEntities(null);
    setFacts(null);
    setNotices([]);
    setFailure(null);
    setAllergiesChecked(false);
  }

  async function runBlocking(body: Record<string, unknown>, signal: AbortSignal, startedAt: number) {
    const result = await invokeAgent(agent.slug, body, signal);
    const totalMs = Math.round(performance.now() - startedAt);
    if (Array.isArray(result.output.entities)) setEntities(result.output.entities);
    else setOutput(typeof result.output.text === 'string' ? result.output.text : JSON.stringify(result.output, null, 2));
    // TASK-1083 — the server's own clock and cost estimate win over this browser's stopwatch.
    const facts = withServerMetrics(
      {
        totalMs,
        promptTokens: result.usage?.promptTokens ?? null,
        completionTokens: result.usage?.completionTokens ?? null,
        provider: result.provider,
        model: result.model,
        versionNumber: agent.versionNumber,
        agentVersionId: result.agentVersionId,
        fragments: result.promptFragments?.selected ?? null,
      },
      result.metrics,
    );
    setFacts(facts);
    setStatus(`Finished in ${((facts.totalMs ?? totalMs) / 1000).toFixed(1)} seconds.`);
    if (preSummary) setAllergiesChecked(recordsStateAllergy(body));
  }

  async function runStream(body: Record<string, unknown>, signal: AbortSignal, startedAt: number) {
    const stream = await openAgentInvocationStream(agent.slug, body, signal);
    let content = '';
    let firstMs: number | null = null;
    const summary: RunSummaryFacts = { versionNumber: agent.versionNumber };
    let serverMetrics: RunMetrics | null = null;
    let ready = false;
    setOutput('');
    for await (const frame of readSseFrames(stream)) {
      const payload = parseJson(frame.data);
      if (frame.event === 'chunk') {
        const piece = field(payload, 'content');
        if (typeof piece === 'string') {
          if (firstMs === null) firstMs = Math.round(performance.now() - startedAt);
          content += piece;
          setOutput(content);
        }
      } else if (frame.event === 'reasoning') {
        const piece = field(payload, 'content');
        if (typeof piece === 'string') setReasoning((previous) => previous + piece);
      } else if (frame.event === 'usage') {
        summary.promptTokens = numberOrNull(field(payload, 'prompt_tokens') ?? field(payload, 'promptTokens'));
        summary.completionTokens = numberOrNull(field(payload, 'completion_tokens') ?? field(payload, 'completionTokens'));
      } else if (frame.event === 'guardrail.notice') {
        const notice = toGuardrailNotice(field(payload, 'type') === 'guardrail.notice' ? payload?.data : payload);
        if (notice) setNotices((previous) => mergeGuardrailNotices(previous, [notice]));
      } else if (frame.event === 'done') {
        const reason = field(payload, 'finish_reason');
        summary.finishReason = typeof reason === 'string' ? reason : null;
        if (payload) setNotices((previous) => mergeGuardrailNotices(previous, toGuardrailNotices(payload)));
        if (preSummary && !ready) {
          // The whole guarded text has arrived: announce it ONCE (never per line, WCAG 4.1.3).
          ready = true;
          setStreaming(false);
          setStatus('Pre-summary ready.');
          setAllergiesChecked(recordsStateAllergy(body));
        }
      } else if (frame.event === 'metrics') {
        // TASK-1083 — the gateway's trailing frame: server latency, first token and the cost estimate.
        serverMetrics = parseRunMetrics(payload);
      } else if (frame.event === 'error') {
        const notice = toGuardrailNotice(field(payload, 'guardrailNotice'));
        const message = field(payload, 'error');
        setFailure(
          notice
            ? { kind: 'guardrail', outcome: { kind: 'blocked', code: null, notice, evaluationIds: [] }, title: '', detail: '' }
            : {
                kind: 'message',
                title: 'The generation failed part-way',
                detail:
                  contextWindowCopy(typeof message === 'string' ? message : null) ??
                  (typeof message === 'string' ? message : 'The model stopped with an error.'),
              },
        );
      }
    }
    const totalMs = Math.round(performance.now() - startedAt);
    const facts = withServerMetrics({ ...summary, firstMs, totalMs }, serverMetrics);
    setFacts(facts);
    if (!ready) setStatus(`Finished in ${((facts.totalMs ?? totalMs) / 1000).toFixed(1)} seconds.`);
  }

  async function run() {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    reset();
    setRunning(true);
    setStatus('Running the agent.');
    const startedAt = performance.now();
    const body = buildInvocationBody(plan, { text, values, context });
    const streamed = isText && stream;
    setStreaming(streamed);
    try {
      if (streamed) await runStream(body, current.signal, startedAt);
      else await runBlocking(body, current.signal, startedAt);
    } catch (error) {
      if (isAbort(error)) {
        setStatus('Stopped.');
        setFacts((previous) => ({ ...previous, totalMs: Math.round(performance.now() - startedAt) }));
      } else {
        setFailure(describeTestFailure(error));
        setStatus('The run failed.');
      }
    } finally {
      if (controller.current === current) {
        setRunning(false);
        setStreaming(false);
      }
    }
  }

  function stop() {
    controller.current?.abort();
    setRunning(false);
    setStreaming(false);
  }

  // TASK-1091 — while a pre-summary streams, its output block is on screen from the start with its space
  // reserved, so lines arriving one by one grow it downward only.
  const reserveOutput = preSummary && streaming;

  return (
    <div className="flex flex-col gap-3">
      <BillingNote agent={agent} />
      {plan.textField ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-text`}>{isText ? 'Message' : 'Text'}</Label>
          <Textarea id={`${ids}-text`} rows={5} value={text} onChange={(event) => setText(event.target.value)} />
        </div>
      ) : null}
      {fields.length ? (
        <fieldset className="flex flex-col gap-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Prompt values</legend>
          <p className="text-muted-foreground text-xs">
            The live version&apos;s prompt reads these. Leave one empty to see what the agent says is missing.
          </p>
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
      {isText ? (
        <>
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
          <div className="flex items-center gap-2">
            <Switch id={`${ids}-stream`} checked={stream} onCheckedChange={setStream} disabled={running} />
            <Label htmlFor={`${ids}-stream`}>Stream the answer</Label>
            <span className="text-muted-foreground text-xs">
              {stream
                ? 'Text appears as it is generated; Stop cancels the generation.'
                : 'Waits for the whole answer, then shows the served model and tokens.'}
            </span>
          </div>
        </>
      ) : null}

      <RunControls running={running} disabledReason={disabledReason} onRun={() => void run()} onStop={stop} reasonId={`${ids}-reason`} />
      <LiveStatus message={status} />

      {failure ? <TestFailurePanel failure={failure} onRetry={running ? undefined : () => void run()} /> : null}
      {notices.length ? <GuardrailNoticeBanner notices={notices} /> : null}
      {running && !output && !entities && !reserveOutput ? <Skeleton className="h-16 w-full" /> : null}
      {reasoning ? (
        <details className="rounded-md border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">Model reasoning</summary>
          <pre tabIndex={0} aria-label="Model reasoning" className="bg-muted mt-2 max-h-48 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">
            {reasoning}
          </pre>
        </details>
      ) : null}
      {(output !== null && output !== '') || reserveOutput ? (
        <OutputBlock
          id={`${ids}-output`}
          title="Output"
          busy={preSummary ? reserveOutput : undefined}
          className={preSummary ? 'min-h-40' : undefined}
        >
          {output ? (
            <pre
              tabIndex={0}
              aria-labelledby={`${ids}-output`}
              className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap"
            >
              {output}
            </pre>
          ) : (
            <div className="flex flex-col gap-2 rounded-md p-3">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          )}
          {allergiesChecked ? (
            <p className="text-muted-foreground flex items-center gap-1 text-xs">
              <IconShieldCheck aria-hidden className="size-4" />
              Allergies checked against prior records
            </p>
          ) : null}
        </OutputBlock>
      ) : null}
      {entities ? (
        <OutputBlock id={`${ids}-entities`} title={`Entities (${entities.length})`}>
          {entities.length ? (
            <div tabIndex={0} aria-labelledby={`${ids}-entities`} className="max-h-80 overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Text</TableHead>
                    <TableHead>Label</TableHead>
                    <TableHead>Position</TableHead>
                    <TableHead>Score</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entities.map((entity, index) => (
                    <TableRow key={`${entity.start}-${index}`}>
                      <TableCell>{entity.text}</TableCell>
                      <TableCell>{entity.label}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {entity.start}–{entity.end}
                      </TableCell>
                      <TableCell>{typeof entity.score === 'number' ? entity.score.toFixed(2) : '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">No entities found in this text.</p>
          )}
        </OutputBlock>
      ) : null}
      {facts ? <RunSummary facts={facts} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Text-to-speech — `POST agents/{slug}/speech`
// ---------------------------------------------------------------------------------------------

function SpeechTest({ agent }: { agent: Agent }) {
  const ids = useId();
  const [text, setText] = useState('');
  const [running, setRunning] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [facts, setFacts] = useState<RunSummaryFacts | null>(null);
  const [failure, setFailure] = useState<TestFailure | null>(null);
  const [status, setStatus] = useState('');
  const controller = useRef<AbortController | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  async function run() {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setFailure(null);
    setFacts(null);
    setRunning(true);
    setStatus('Synthesising speech.');
    const startedAt = performance.now();
    try {
      const blob = await synthesizeAgentSpeech(agent.slug, text, current.signal);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(blob);
      setAudioUrl(urlRef.current);
      const totalMs = Math.round(performance.now() - startedAt);
      setFacts({ totalMs, versionNumber: agent.versionNumber });
      setStatus(`Speech ready after ${(totalMs / 1000).toFixed(1)} seconds.`);
    } catch (error) {
      if (isAbort(error)) setStatus('Stopped.');
      else {
        setFailure(describeTestFailure(error));
        setStatus('The run failed.');
      }
    } finally {
      if (controller.current === current) setRunning(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <BillingNote agent={agent} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-text`}>Text to speak</Label>
        <Textarea id={`${ids}-text`} rows={4} value={text} onChange={(event) => setText(event.target.value)} />
        <p className="text-muted-foreground text-xs">The voice, speed and format are the agent&apos;s own.</p>
      </div>
      <RunControls
        running={running}
        disabledReason={text.trim() ? null : 'Enter some text to run.'}
        onRun={() => void run()}
        onStop={() => {
          controller.current?.abort();
          setRunning(false);
        }}
        reasonId={`${ids}-reason`}
      />
      <LiveStatus message={status} />
      {failure ? <TestFailurePanel failure={failure} onRetry={running ? undefined : () => void run()} /> : null}
      {running ? <Skeleton className="h-10 w-full" /> : null}
      {audioUrl ? (
        <OutputBlock id={`${ids}-audio`} title="Synthesised speech">
          <audio controls src={audioUrl} aria-labelledby={`${ids}-audio`} className="w-full" />
        </OutputBlock>
      ) : null}
      {facts ? <RunSummary facts={facts} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Speech-to-text — `POST media` → `POST agents/{slug}/transcriptions` → the job
// ---------------------------------------------------------------------------------------------

function TranscriptionTest({ agent }: { agent: Agent }) {
  const ids = useId();
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'starting'>('idle');
  const [jobId, setJobId] = useState<string | null>(null);
  const [failure, setFailure] = useState<TestFailure | null>(null);
  const [stopping, setStopping] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const job = useAgentTranscriptionJob(jobId);

  useEffect(() => () => controller.current?.abort(), []);

  const jobStatus = job.data?.status ?? null;
  const jobRunning = !!jobId && (!jobStatus || !TERMINAL_TRANSCRIPTION_STATUSES.includes(jobStatus));
  const running = phase !== 'idle' || jobRunning;
  const status =
    phase === 'uploading'
      ? 'Uploading the audio.'
      : phase === 'starting'
        ? 'Starting the transcription.'
        : jobStatus === 'COMPLETED'
          ? 'Transcription finished.'
          : jobStatus === 'CANCELLED'
            ? 'Stopped.'
            : jobStatus === 'FAILED' || jobStatus === 'DEAD'
              ? 'The transcription failed.'
              : jobId
                ? 'Transcribing.'
                : '';

  async function run() {
    if (!file) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setFailure(null);
    setJobId(null);
    try {
      setPhase('uploading');
      const media = await uploadAgentTestMedia(file, current.signal);
      setPhase('starting');
      const started = await startAgentTranscription(agent.slug, { mediaId: media.mediaId });
      setJobId(started.id);
    } catch (error) {
      if (!isAbort(error)) setFailure(describeTestFailure(error));
    } finally {
      setPhase('idle');
    }
  }

  async function stop() {
    controller.current?.abort();
    if (!jobId) return;
    setStopping(true);
    try {
      await cancelAgentTranscriptionJob(jobId);
      await job.refetch();
    } catch (error) {
      setFailure(describeTestFailure(error));
    } finally {
      setStopping(false);
    }
  }

  const completedMs =
    job.data?.completedAt && job.data.queuedAt ? new Date(job.data.completedAt).getTime() - new Date(job.data.queuedAt).getTime() : null;

  return (
    <div className="flex flex-col gap-3">
      <BillingNote agent={agent} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-file`}>Audio file</Label>
        <Input
          id={`${ids}-file`}
          type="file"
          accept="audio/*"
          aria-describedby={`${ids}-file-hint`}
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
        <p id={`${ids}-file-hint`} className="text-muted-foreground text-xs">
          {file ? `${file.name} · ${(file.size / 1024).toFixed(0)} KB. ` : ''}A recording (wav, mp3, m4a, ogg, flac, webm). It is stored in the
          tenant&apos;s audio bucket like any upload, then transcribed by this agent in its own default language.
        </p>
      </div>
      <RunControls
        running={running || stopping}
        disabledReason={file ? null : 'Choose an audio file to run.'}
        onRun={() => void run()}
        onStop={() => void stop()}
        reasonId={`${ids}-reason`}
      />
      <LiveStatus message={status} />
      {jobRunning ? (
        <div className="flex flex-col gap-1">
          <Progress value={job.data?.progress ?? 0} aria-label="Transcription progress" />
          <span className="text-muted-foreground text-xs">
            {jobStatus === 'QUEUED' || !jobStatus ? 'Queued' : `Transcribing — ${job.data?.progress ?? 0}%`}
          </span>
        </div>
      ) : null}
      {failure ? <TestFailurePanel failure={failure} onRetry={running ? undefined : () => void run()} /> : null}
      {job.error ? <TestFailurePanel failure={describeTestFailure(job.error)} onRetry={() => void job.refetch()} /> : null}
      {jobStatus === 'FAILED' || jobStatus === 'DEAD' ? (
        <TestFailurePanel
          failure={{
            kind: 'message',
            title: 'The transcription failed',
            detail: job.data?.errorMessage ?? 'The speech service could not transcribe this recording.',
          }}
          onRetry={() => void run()}
        />
      ) : null}
      {jobStatus === 'COMPLETED' ? (
        <OutputBlock id={`${ids}-transcript`} title="Transcript">
          <pre
            tabIndex={0}
            aria-labelledby={`${ids}-transcript`}
            className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap"
          >
            {job.data?.resultText?.trim() ? job.data.resultText : 'No speech was recognised in this recording.'}
          </pre>
        </OutputBlock>
      ) : null}
      {jobStatus === 'COMPLETED' ? <RunSummary facts={{ totalMs: completedMs, versionNumber: agent.versionNumber }} /> : null}
    </div>
  );
}

export function PublishedTestPanel({ agent }: PublishedTestPanelProps) {
  // Keyed by version so switching the inspected agent never carries one run's state into another.
  if (agent.task === 'TEXT_TO_SPEECH') return <SpeechTest key={agent.id} agent={agent} />;
  if (agent.task === 'SPEECH_TO_TEXT') return <TranscriptionTest key={agent.id} agent={agent} />;
  return <InvocationTest key={agent.id} agent={agent} />;
}
