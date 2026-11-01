/**
 * TASK-1114 AC-1 — a PURE fold from v2 envelopes to the inspector's `RunTrace`:
 * `run → node → attempt → {llm call, guardrail check, prompt composed, binding, output validation}`.
 *
 * Ordering follows the run protocol (`shared/sandbox/api/run-fold.ts`): events are folded in `seq`
 * order and one `seq` is folded once, so a late, duplicated or out-of-order frame never adds a span.
 * Span ids are derived from the run's own identifiers (node id, node attempt, model attempt, seq),
 * never from arrival order, which is what keeps them stable across refolds.
 *
 * Unlike the Test tab's `RunView`, a `run.resync` snapshot is MERGED over the spans already folded
 * (statuses and durations are taken from the snapshot): a debugger keeps what it saw.
 *
 * Every `data` read is defensive — a debugging surface must not crash on the one frame it did not
 * expect.
 */
import type { BoundInput, GuardrailEventData, ModelRequestData, PromptComposedData, RunTokens } from '@/shared/sandbox/api/run-protocol';
import type { CostEstimate, ModelCallDetail, ModelResponseData, RunTrace, RunTraceStatus, Span, SpanKind, SpanStatus, TraceEnvelope } from './types';

/** Agent runs (and the adapters below) put every node-scoped event on this node. */
export const AGENT_NODE_ID = 'agent';

type CallKind = 'llm' | 'tts' | 'asr';

export interface FoldRunTraceOptions {
  runId?: string | null;
  /** What a model call is: an LLM call (default), a speech synthesis or a transcription. */
  callKind?: CallKind;
  /** Overrides the kind `run.started` reports (the adapters set their own). */
  kind?: RunTrace['kind'];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function tokensOf(value: unknown): RunTokens | undefined {
  if (!isRecord(value)) return undefined;
  const tin = num(value.in);
  const tout = num(value.out);
  if (tin === undefined && tout === undefined) return undefined;
  return { in: tin ?? 0, out: tout ?? 0 };
}

function costOf(value: unknown): CostEstimate | undefined {
  if (!isRecord(value)) return undefined;
  const amount = num(value.amount);
  const currency = str(value.currency);
  return amount !== undefined && currency ? { amount, currency } : undefined;
}

/** One event per `seq`, first arrival wins, ordered by `seq`. */
export function dedupeBySeq(events: readonly TraceEnvelope[]): TraceEnvelope[] {
  const bySeq = new Map<number, TraceEnvelope>();
  for (const event of events) {
    if (!isRecord(event) || typeof event.seq !== 'number' || typeof event.type !== 'string') continue;
    if (!bySeq.has(event.seq)) bySeq.set(event.seq, event);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

const RUN_STATUS: Record<string, RunTraceStatus> = {
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELED: 'cancelled',
  CANCELLED: 'cancelled',
  TIMED_OUT: 'timed_out',
};

const NODE_STATUS: Record<string, SpanStatus> = {
  waiting: 'pending',
  running: 'running',
  completed: 'ok',
  degraded: 'degraded',
  failed: 'error',
  skipped: 'skipped',
};

function spanStatusOfRun(status: RunTraceStatus): SpanStatus {
  switch (status) {
    case 'completed':
      return 'ok';
    case 'failed':
    case 'timed_out':
      return 'error';
    case 'cancelled':
      return 'cancelled';
    case 'idle':
      return 'pending';
    default:
      return 'running';
  }
}

const CALL_NAME: Record<CallKind, string> = { llm: 'LLM call', tts: 'Speech synthesis', asr: 'Transcription' };
const CALL_KINDS: ReadonlySet<SpanKind> = new Set(['llm', 'tts', 'asr']);

/** The summed cost of the calls priced in the first call's currency, rounded to a micro-unit. */
function sumCost(calls: readonly Span[]): CostEstimate | undefined {
  const priced = calls.filter((call) => call.cost);
  if (priced.length === 0) return undefined;
  const currency = priced[0]!.cost!.currency;
  const amount = priced.filter((call) => call.cost!.currency === currency).reduce((sum, call) => sum + call.cost!.amount, 0);
  return { amount: Math.round(amount * 1e6) / 1e6, currency };
}

class TraceFolder {
  readonly trace: RunTrace;
  private readonly base: number | undefined;
  private readonly callKind: CallKind;
  private readonly currentAttempt = new Map<string, string>();
  private readonly currentCall = new Map<string, string>();
  private readonly pendingPromptId = new Map<string, string>();
  private runTokens: RunTokens | undefined;

  constructor(events: TraceEnvelope[], options: FoldRunTraceOptions) {
    this.callKind = options.callKind ?? 'llm';
    const started = events.find((event) => event.type === 'run.started');
    const baseTs = Date.parse((started ?? events[0])?.ts ?? '');
    this.base = Number.isFinite(baseTs) ? baseTs : undefined;
    this.trace = {
      runId: options.runId ?? events[0]?.runId ?? null,
      ...(options.kind ? { kind: options.kind } : {}),
      status: 'idle',
      ...(this.base !== undefined ? { startEpochMs: this.base } : {}),
      attempts: 0,
      rootId: 'run',
      spans: { run: { id: 'run', parentId: null, kind: 'run', name: 'Run', status: 'pending', startMs: 0, seqs: [], children: [] } },
      events,
      lastSeq: 0,
    };
  }

  private rel(ts: string): number {
    const at = Date.parse(ts);
    if (!Number.isFinite(at) || this.base === undefined) return 0;
    return Math.max(0, at - this.base);
  }

  private add(span: Omit<Span, 'seqs' | 'children'>, seq: number): Span {
    const created: Span = { ...span, seqs: [seq], children: [] };
    this.trace.spans[created.id] = created;
    if (created.parentId) this.trace.spans[created.parentId]?.children.push(created.id);
    return created;
  }

  private touch(span: Span, seq: number): void {
    if (!span.seqs.includes(seq)) span.seqs.push(seq);
  }

  private running(): void {
    if (this.trace.status === 'idle') this.trace.status = 'running';
    const run = this.trace.spans.run!;
    if (run.status === 'pending') run.status = 'running';
  }

  private node(nodeId: string, ts: string, seq: number): Span {
    const id = `node:${nodeId}`;
    const existing = this.trace.spans[id];
    if (existing) {
      this.touch(existing, seq);
      return existing;
    }
    return this.add({ id, parentId: 'run', kind: 'node', name: nodeId, status: 'running', startMs: this.rel(ts), nodeId }, seq);
  }

  private attempt(nodeId: string, ts: string, seq: number, attempt?: number): Span {
    const node = this.node(nodeId, ts, seq);
    const current = this.currentAttempt.get(nodeId);
    if (attempt === undefined && current) {
      const span = this.trace.spans[current]!;
      this.touch(span, seq);
      return span;
    }
    const n = attempt ?? 1;
    const id = `${node.id}/a${n}`;
    const existing = this.trace.spans[id];
    if (existing) {
      this.currentAttempt.set(nodeId, id);
      this.touch(existing, seq);
      return existing;
    }
    const span = this.add({ id, parentId: node.id, kind: 'attempt', name: `Attempt ${n}`, status: 'running', startMs: this.rel(ts), nodeId, attempt: n }, seq);
    this.currentAttempt.set(nodeId, id);
    return span;
  }

  private settle(span: Span, status: SpanStatus, endMs: number, durationMs?: number): void {
    span.status = status;
    span.endMs = endMs;
    span.durationMs = durationMs ?? (span.startMs !== undefined ? Math.max(0, endMs - span.startMs) : undefined);
  }

  /** Settles every still-running span below the run, as a terminal event does. */
  private settleRunning(status: SpanStatus, at: number): void {
    for (const span of Object.values(this.trace.spans)) {
      if (span.id !== 'run' && span.status === 'running') this.settle(span, status, at);
    }
  }

  private setOutput(span: Span, field: string, value: unknown): void {
    span.outputs = { ...(span.outputs ?? {}), [field]: value };
  }

  private appendOutput(span: Span, field: string, text: string): void {
    const previous = span.outputs?.[field];
    this.setOutput(span, field, `${typeof previous === 'string' ? previous : ''}${text}`);
  }

  private runningCall(attemptId: string): Span | undefined {
    const id = this.currentCall.get(attemptId);
    const span = id ? this.trace.spans[id] : undefined;
    return span && span.status === 'running' ? span : undefined;
  }

  apply(event: TraceEnvelope): void {
    const data = isRecord(event.data) ? event.data : {};
    if (event.type !== 'ping') this.trace.lastSeq = Math.max(this.trace.lastSeq, event.seq);
    const at = this.rel(event.ts);
    const run = this.trace.spans.run!;

    switch (event.type) {
      case 'ping':
        return;
      case 'run.started': {
        this.running();
        this.touch(run, event.seq);
        if (!this.trace.kind && (data.kind === 'agent' || data.kind === 'workflow')) this.trace.kind = data.kind;
        const slug = str(data.slug);
        if (slug) run.name = typeof data.versionNumber === 'number' ? `${slug} · v${data.versionNumber}` : slug;
        return;
      }
      case 'run.completed':
      case 'run.failed':
      case 'run.cancelled': {
        this.touch(run, event.seq);
        const status = RUN_STATUS[String(data.status)] ?? (event.type === 'run.completed' ? 'completed' : event.type === 'run.failed' ? 'failed' : 'cancelled');
        this.trace.status = status;
        this.trace.durationMs = num(data.durationMs) ?? at;
        this.runTokens = tokensOf(data.tokens) ?? this.runTokens;
        if (isRecord(data.error)) this.trace.error = { code: String(data.error.code ?? 'RUN_FAILED'), ...(str(data.error.message) ? { message: str(data.error.message) } : {}) };
        if (event.type === 'run.cancelled' && str(data.reason)) this.trace.cancelReason = str(data.reason);
        this.settleRunning(spanStatusOfRun(status), at);
        this.settle(run, spanStatusOfRun(status), this.trace.durationMs, this.trace.durationMs);
        return;
      }
      case 'run.paused':
        this.running();
        this.trace.status = 'paused';
        this.touch(run, event.seq);
        return;
      case 'run.resync': {
        this.touch(run, event.seq);
        this.trace.resync = { reason: String(data.reason ?? 'gap'), seq: event.seq };
        const snapshot = isRecord(data.snapshot) ? data.snapshot : {};
        const status = RUN_STATUS[String(snapshot.status)];
        if (status) this.trace.status = status;
        const nodes = isRecord(snapshot.nodes) ? snapshot.nodes : {};
        for (const [nodeId, entry] of Object.entries(nodes)) {
          const node = this.node(nodeId, event.ts, event.seq);
          if (!isRecord(entry)) continue;
          const mapped = NODE_STATUS[String(entry.status)];
          if (mapped) node.status = mapped;
          const duration = num(entry.durationMs);
          if (duration !== undefined) node.durationMs = duration;
        }
        const outputs = isRecord(snapshot.outputs) ? snapshot.outputs : {};
        for (const [nodeId, fields] of Object.entries(outputs)) {
          if (isRecord(fields)) this.node(nodeId, event.ts, event.seq).outputs = { ...fields };
        }
        if (status && status !== 'running') {
          // The stream closes on a terminal resync: nothing left running will ever settle (review C-2).
          this.settleRunning(spanStatusOfRun(status), at);
          run.status = spanStatusOfRun(status);
        }
        return;
      }
      default:
        break;
    }

    const nodeId = event.nodeId ?? (this.trace.kind === 'agent' || this.trace.kind === 'task' || this.trace.kind === 'tts' ? AGENT_NODE_ID : undefined);
    if (!nodeId) {
      this.running();
      this.touch(run, event.seq);
      return;
    }
    this.running();

    switch (event.type) {
      case 'node.started': {
        const n = num(data.attempt) && (data.attempt as number) >= 1 ? (data.attempt as number) : 1;
        const node = this.node(nodeId, event.ts, event.seq);
        node.status = 'running';
        node.endMs = undefined;
        node.durationMs = undefined;
        const label = str(data.label);
        if (label) node.name = label;
        this.attempt(nodeId, event.ts, event.seq, n);
        return;
      }
      case 'node.completed':
      case 'node.failed': {
        const node = this.node(nodeId, event.ts, event.seq);
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const failed = event.type === 'node.failed';
        const status: SpanStatus = failed ? 'error' : data.status === 'DEGRADED' ? 'degraded' : data.status === 'SKIPPED' ? 'skipped' : 'ok';
        this.settle(attempt, status, at, num(data.durationMs));
        const tokens = tokensOf(data.tokens);
        if (tokens) attempt.tokens = tokens;
        const error = isRecord(data.error) ? data.error : undefined;
        if (error) attempt.error = { code: String(error.code ?? 'NODE_FAILED'), ...(str(error.message) ? { message: str(error.message) } : {}) };
        else if (str(data.errorCode)) attempt.error = { code: str(data.errorCode)!, ...(str(data.errorMessage) ? { message: str(data.errorMessage) } : {}) };
        if (failed && data.willRetry === true) {
          attempt.willRetry = true;
          return;
        }
        this.settle(node, status, at);
        if (tokens) node.tokens = tokens;
        if (attempt.error) node.error = attempt.error;
        return;
      }
      case 'model.request': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const request = data as Partial<ModelRequestData>;
        const n = num(request.attempt) ?? 1;
        const id = `${attempt.id}/c${n}`;
        const existing = this.trace.spans[id];
        const promptId = this.pendingPromptId.get(attempt.id);
        const model = {
          attempt: n,
          ...(str(request.provider) ? { provider: request.provider } : {}),
          ...(str(request.model) ? { model: request.model } : {}),
          ...(typeof request.fallback === 'boolean' ? { fallback: request.fallback } : {}),
          ...(typeof request.stream === 'boolean' ? { stream: request.stream } : {}),
          ...(isRecord(request.parameters) ? { parameters: request.parameters } : {}),
          ...(promptId ? { composedPromptId: promptId } : {}),
        };
        if (existing) {
          existing.model = { ...existing.model, ...model };
          this.touch(existing, event.seq);
        } else {
          this.add({ id, parentId: attempt.id, kind: this.callKind, name: `${CALL_NAME[this.callKind]} · attempt ${n}`, status: 'running', startMs: at, nodeId, attempt: n, model }, event.seq);
        }
        this.currentCall.set(attempt.id, id);
        return;
      }
      case 'model.response': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const response = data as unknown as ModelResponseData;
        const n = num(response.attempt) ?? 1;
        const id = `${attempt.id}/c${n}`;
        const latency = num(response.latencyMs);
        // One span per settled response (review C-1): a NotePlan settles several candidates on one
        // model attempt behind one deduped `model.request`. The first settles the running request
        // span; each later one is a sibling call carrying the request's model identity.
        const first = this.trace.spans[id];
        let call: Span;
        if (first && first.status === 'running') {
          call = first;
          this.touch(call, event.seq);
        } else {
          const sibling = first !== undefined;
          // The request's model identity; never the first call's prompt record or response.
          const requested: ModelCallDetail = { ...first?.model, attempt: n, composedPromptId: undefined, response: undefined };
          const promptId = this.pendingPromptId.get(attempt.id);
          call = this.add(
            {
              id: sibling ? `${id}/r${event.seq}` : id,
              parentId: attempt.id,
              kind: this.callKind,
              name: `${CALL_NAME[this.callKind]} · attempt ${n}${sibling ? ` · call ${childrenOf(this.trace, attempt.id).filter((s) => CALL_KINDS.has(s.kind) && s.model?.attempt === n).length + 1}` : ''}`,
              status: 'running',
              startMs: Math.max(0, at - (latency ?? 0)),
              nodeId,
              attempt: n,
              model: { ...requested, ...(sibling && promptId ? { composedPromptId: promptId } : {}) },
            },
            event.seq,
          );
        }
        this.currentCall.set(attempt.id, call.id);
        const status: SpanStatus = response.outcome === 'error' ? 'error' : response.outcome === 'cancelled' ? 'cancelled' : 'ok';
        this.settle(call, status, at, latency);
        const firstMs = num(response.ttftMs) ?? num(response.ttfaMs);
        if (firstMs !== undefined && call.startMs !== undefined) call.firstTokenMs = call.startMs + firstMs;
        const tokens = tokensOf(response.tokens);
        if (tokens) call.tokens = tokens;
        const cost = costOf(response.costEstimate);
        if (cost) call.cost = cost;
        if (str(response.errorCode)) call.error = { code: response.errorCode! };
        call.model = {
          ...call.model!,
          attempt: n,
          ...(str(response.provider) ? { provider: response.provider } : {}),
          ...(str(response.model) ? { model: response.model } : {}),
          ...(str(response.composedPromptId) ? { composedPromptId: response.composedPromptId } : {}),
          response: { ...response },
        };
        return;
      }
      case 'output.text.delta': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const field = str(data.field) ?? 'text';
        const text = String(data.text ?? '');
        this.appendOutput(attempt, field, text);
        this.appendOutput(this.node(nodeId, event.ts, event.seq), field, text);
        const call = this.runningCall(attempt.id);
        if (call) {
          this.touch(call, event.seq);
          this.appendOutput(call, field, text);
          if (call.firstTokenMs === undefined && field !== 'reasoning') call.firstTokenMs = at;
        }
        return;
      }
      case 'output.audio.delta': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const field = str(data.field) ?? 'audio';
        const previous = attempt.outputs?.[field];
        const chunks = isRecord(previous) && typeof previous.chunks === 'number' ? previous.chunks : 0;
        const value = { format: data.format, chunks: chunks + 1 };
        this.setOutput(attempt, field, value);
        this.setOutput(this.node(nodeId, event.ts, event.seq), field, value);
        const call = this.runningCall(attempt.id);
        if (call) {
          this.touch(call, event.seq);
          if (call.firstTokenMs === undefined) call.firstTokenMs = at;
        }
        return;
      }
      case 'output.data': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const field = str(data.field) ?? 'value';
        this.setOutput(attempt, field, data.value);
        this.setOutput(this.node(nodeId, event.ts, event.seq), field, data.value);
        const call = this.runningCall(attempt.id);
        if (call) {
          this.touch(call, event.seq);
          this.setOutput(call, field, data.value);
        }
        return;
      }
      case 'guardrail.inbound':
      case 'guardrail.outbound': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const direction = event.type === 'guardrail.inbound' ? 'inbound' : 'outbound';
        const guardrail = data as unknown as GuardrailEventData;
        const latency = num(guardrail.latencyMs) ?? 0;
        const status: SpanStatus = guardrail.action === 'BLOCK' ? 'error' : guardrail.action === 'WARN' || guardrail.action === 'REDACT' ? 'degraded' : 'ok';
        const span = this.add({ id: `${attempt.id}/g${event.seq}`, parentId: attempt.id, kind: 'guardrail', name: `Guardrail · ${direction}`, status, startMs: Math.max(0, at - latency), nodeId, guardrail: { ...guardrail, direction } }, event.seq);
        this.settle(span, status, at, latency);
        return;
      }
      case 'prompt.composed': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const prompt = data as unknown as PromptComposedData;
        const span = this.add({ id: `${attempt.id}/p${event.seq}`, parentId: attempt.id, kind: 'prompt', name: 'Prompt composed', status: 'ok', startMs: at, nodeId, prompt }, event.seq);
        this.settle(span, 'ok', at, 0);
        if (str(prompt.composedPromptId)) this.pendingPromptId.set(attempt.id, prompt.composedPromptId!);
        return;
      }
      case 'data.bound': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const bindings = Array.isArray(data.inputs) ? (data.inputs.filter(isRecord) as unknown as BoundInput[]) : [];
        attempt.bindings = bindings;
        const span = this.add({ id: `${attempt.id}/b${event.seq}`, parentId: attempt.id, kind: 'binding', name: 'Bindings', status: 'ok', startMs: at, nodeId, bindings }, event.seq);
        this.settle(span, 'ok', at, 0);
        return;
      }
      case 'output.validated': {
        const attempt = this.attempt(nodeId, event.ts, event.seq);
        const valid = data.valid === true;
        const problems = Array.isArray(data.problems) ? data.problems.filter((p): p is string => typeof p === 'string') : [];
        const status: SpanStatus = valid ? 'ok' : 'error';
        const span = this.add(
          { id: `${attempt.id}/v${event.seq}`, parentId: attempt.id, kind: 'validation', name: 'Output validation', status, startMs: at, nodeId, validation: { valid, problems, ...(str(data.field) ? { field: str(data.field) } : {}) }, ...(valid ? {} : { error: { code: 'OUTPUT_INVALID', message: problems.join('; ') } }) },
          event.seq,
        );
        this.settle(span, status, at, 0);
        return;
      }
      default: {
        // input.validated, binding.warning, consultation.read, transcript.*, guardrail.notice: log only.
        const current = this.currentAttempt.get(nodeId);
        const span = this.trace.spans[current ?? `node:${nodeId}`];
        if (span) this.touch(span, event.seq);
        return;
      }
    }
  }

  finish(): RunTrace {
    const spans = Object.values(this.trace.spans);
    const calls = spans.filter((span) => CALL_KINDS.has(span.kind)).sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));
    this.trace.attempts = calls.length;

    const callTokens = calls.reduce<RunTokens | undefined>((sum, call) => (call.tokens ? { in: (sum?.in ?? 0) + call.tokens.in, out: (sum?.out ?? 0) + call.tokens.out } : sum), undefined);
    const nodeTokens = spans
      .filter((span) => span.kind === 'node')
      .reduce<RunTokens | undefined>((sum, node) => (node.tokens ? { in: (sum?.in ?? 0) + node.tokens.in, out: (sum?.out ?? 0) + node.tokens.out } : sum), undefined);
    // A node that reported no tokens of its own sums its calls (review C-1); cost is always summed.
    for (const node of spans.filter((span) => span.kind === 'node')) {
      const own = descendantsOf(this.trace, node.id).filter((span) => CALL_KINDS.has(span.kind));
      if (!node.tokens) {
        const sum = own.reduce<RunTokens | undefined>((acc, call) => (call.tokens ? { in: (acc?.in ?? 0) + call.tokens.in, out: (acc?.out ?? 0) + call.tokens.out } : acc), undefined);
        if (sum) node.tokens = sum;
      }
      const cost = sumCost(own);
      if (cost) node.cost = cost;
    }
    const reported = this.runTokens && (this.runTokens.in > 0 || this.runTokens.out > 0) ? this.runTokens : undefined;
    const tokens = reported ?? callTokens ?? nodeTokens ?? this.runTokens;
    if (tokens) this.trace.tokens = tokens;

    const cost = sumCost(calls);
    if (cost) this.trace.cost = cost;

    const serving = [...calls].reverse().find((call) => call.status === 'ok') ?? calls.find((call) => call.firstTokenMs !== undefined);
    if (serving) {
      const declared = num(serving.model?.response?.ttftMs) ?? num(serving.model?.response?.ttfaMs);
      const observed = serving.firstTokenMs !== undefined && serving.startMs !== undefined ? serving.firstTokenMs - serving.startMs : undefined;
      const ttft = declared ?? observed;
      if (ttft !== undefined) this.trace.ttftMs = ttft;
    }
    const requestId = [...calls].reverse().map((call) => call.model?.response?.requestId).find((id) => typeof id === 'string' && id.length > 0);
    if (requestId) this.trace.requestId = requestId;

    const run = this.trace.spans.run!;
    if (this.trace.durationMs === undefined && this.trace.events.length > 0) {
      const last = this.trace.events[this.trace.events.length - 1]!;
      run.endMs = this.rel(last.ts);
      run.durationMs = run.endMs;
    }
    return this.trace;
  }
}

/** Folds v2 envelopes (any order, duplicates allowed) into a `RunTrace`. Pure. */
export function foldRunTrace(events: readonly TraceEnvelope[], options: FoldRunTraceOptions = {}): RunTrace {
  const ordered = dedupeBySeq(events);
  const folder = new TraceFolder(ordered, options);
  for (const event of ordered) folder.apply(event);
  return folder.finish();
}

export function childrenOf(trace: RunTrace, spanId: string): Span[] {
  return (trace.spans[spanId]?.children ?? []).map((id) => trace.spans[id]!).filter(Boolean);
}

/** The model calls (LLM, TTS, ASR) of one attempt, in attempt order — fallbacks are siblings. */
export function llmCallsOf(trace: RunTrace, attemptSpanId: string): Span[] {
  return childrenOf(trace, attemptSpanId)
    .filter((span) => CALL_KINDS.has(span.kind))
    .sort((a, b) => (a.model?.attempt ?? 0) - (b.model?.attempt ?? 0));
}

export function isModelCallSpan(span: Span): boolean {
  return CALL_KINDS.has(span.kind);
}

/** Every span under `spanId`, depth-first (the span itself excluded). */
export function descendantsOf(trace: RunTrace, spanId: string): Span[] {
  const out: Span[] = [];
  const walk = (id: string) => {
    for (const child of trace.spans[id]?.children ?? []) {
      const span = trace.spans[child];
      if (!span) continue;
      out.push(span);
      walk(child);
    }
  };
  walk(spanId);
  return out;
}

/** The events that built a span and its descendants (the Raw tab), in seq order. */
export function eventsOfSpan(trace: RunTrace, span: Span): TraceEnvelope[] {
  const seqs = new Set([span, ...descendantsOf(trace, span.id)].flatMap((s) => s.seqs));
  return trace.events.filter((event) => seqs.has(event.seq));
}

/** The first failed leaf-level span (a call, check or validation), else the deepest failed span. */
export function failingSpanOf(trace: RunTrace): Span | undefined {
  const order = [trace.spans[trace.rootId]!, ...descendantsOf(trace, trace.rootId)];
  const failed = order.filter((span) => span.status === 'error');
  return failed.find((span) => span.kind !== 'run' && span.kind !== 'node' && span.kind !== 'attempt') ?? failed[failed.length - 1];
}

export function isTerminalTrace(trace: RunTrace): boolean {
  return trace.status === 'completed' || trace.status === 'failed' || trace.status === 'cancelled' || trace.status === 'timed_out';
}

// ── Adapters ────────────────────────────────────────────────────────────────────────────────────

class EnvelopeWriter {
  readonly events: TraceEnvelope[] = [];
  private seq = 0;
  constructor(private readonly runId: string) {}
  push(type: string, atMs: number, data: unknown, nodeId?: string): void {
    this.seq += 1;
    this.events.push({ seq: this.seq, runId: this.runId, type, ts: new Date(atMs).toISOString(), ...(nodeId ? { nodeId } : {}), data });
  }
}

/** A TEXT task frame (`shared/streams/use-task-stream.ts` `TextStreamFrame`) with its arrival time. */
export interface TaskStreamFrameInput {
  type: 'chunk' | 'reasoning' | 'meta' | 'usage' | 'done' | 'error' | string;
  content?: string | null;
  data?: Record<string, unknown> | null;
  /** Epoch ms the frame arrived; defaults to `startedAt`. */
  receivedAt?: number;
}

export interface FromTaskStreamOptions {
  taskId: string;
  provider?: string;
  model?: string;
  parameters?: ModelRequestData['parameters'];
  /** Epoch ms the task was submitted. */
  startedAt?: number;
}

/** Draft TEXT task frames → one run with one LLM call on the `agent` node. */
export function fromTaskStream(frames: readonly TaskStreamFrameInput[], options: FromTaskStreamOptions): RunTrace {
  const start = options.startedAt ?? frames[0]?.receivedAt ?? 0;
  const out = new EnvelopeWriter(options.taskId);
  const provider = options.provider ?? '';
  const model = options.model ?? '';
  out.push('run.started', start, { kind: 'agent', slug: options.taskId, versionNumber: 0 });
  out.push('model.request', start, { provider, model, attempt: 1, fallback: false, stream: true, ...(options.parameters ? { parameters: options.parameters } : {}) }, AGENT_NODE_ID);
  let requestId: string | undefined;
  let tokens: RunTokens | undefined;
  for (const frame of frames) {
    const at = frame.receivedAt ?? start;
    const data = frame.data ?? {};
    switch (frame.type) {
      case 'meta':
        requestId = str(data.generation_id) ?? str(data.request_id) ?? requestId;
        break;
      case 'chunk':
        out.push('output.text.delta', at, { field: 'text', text: frame.content ?? '' }, AGENT_NODE_ID);
        break;
      case 'reasoning':
        out.push('output.text.delta', at, { field: 'reasoning', text: frame.content ?? '' }, AGENT_NODE_ID);
        break;
      case 'usage': {
        const tin = num(data.prompt_tokens);
        const tout = num(data.completion_tokens);
        if (tin !== undefined || tout !== undefined) tokens = { in: tin ?? 0, out: tout ?? 0 };
        break;
      }
      case 'done':
        out.push(
          'model.response',
          at,
          { attempt: 1, provider, model, outcome: 'ok', latencyMs: Math.max(0, at - start), ...(str(data.finish_reason) ? { finishReason: data.finish_reason } : {}), ...(tokens ? { tokens } : {}), ...(requestId ? { requestId } : {}) },
          AGENT_NODE_ID,
        );
        out.push('run.completed', at, { status: 'COMPLETED', durationMs: Math.max(0, at - start), ...(tokens ? { tokens } : {}) });
        break;
      case 'error': {
        const message = str(data.error) ?? 'Generation failed';
        const code = str(data.code) ?? 'TEXT_TASK_FAILED';
        out.push('model.response', at, { attempt: 1, provider, model, outcome: 'error', errorCode: code, latencyMs: Math.max(0, at - start), ...(tokens ? { tokens } : {}), ...(requestId ? { requestId } : {}) }, AGENT_NODE_ID);
        out.push('run.failed', at, { status: 'FAILED', durationMs: Math.max(0, at - start), error: { code, message } });
        break;
      }
      default:
        break;
    }
  }
  const trace = foldRunTrace(out.events, { runId: options.taskId, kind: 'task' });
  if (requestId && !trace.requestId) trace.requestId = requestId;
  return trace;
}

/** The frozen `metrics` of the TTS blob response (README "TTS blob response"). */
export interface TtsBlobMetrics {
  ttfaMs?: number;
  synthesisMs?: number;
  audioSeconds?: number;
  characters?: number;
  sampleRate?: number;
  format?: string;
  device?: string;
  provider?: string;
  model?: string;
  connectionId?: string;
  byteSource?: string;
  responseBytes?: number;
}

export interface TtsBlobResult {
  mediaId?: string;
  url?: string;
  expiresAt?: string;
  format?: string;
  sampleRate?: number;
  durationMs?: number;
  metrics?: TtsBlobMetrics;
}

export interface FromTtsBlobOptions {
  runId: string;
  /** Epoch ms the synthesis was requested. */
  startedAt?: number;
}

/** A settled TTS blob → one run with one synthesis call. AC-15's `model.response` is the blob's `metrics`. */
export function fromTtsBlob(blob: TtsBlobResult, options: FromTtsBlobOptions): RunTrace {
  const start = options.startedAt ?? 0;
  const metrics = blob.metrics ?? {};
  const latency = metrics.synthesisMs ?? blob.durationMs ?? 0;
  const provider = metrics.provider ?? '';
  const model = metrics.model ?? '';
  const out = new EnvelopeWriter(options.runId);
  out.push('run.started', start, { kind: 'agent', slug: 'tts', versionNumber: 0 });
  out.push('model.request', start, { provider, model, attempt: 1, fallback: false, stream: false }, 'tts');
  out.push('output.data', start + latency, { field: 'audio', value: { mediaId: blob.mediaId, url: blob.url, format: blob.format ?? metrics.format, durationMs: blob.durationMs } }, 'tts');
  const response: ModelResponseData = {
    attempt: 1,
    provider,
    model,
    outcome: 'ok',
    latencyMs: latency,
    ...(metrics.connectionId ? { connectionId: metrics.connectionId } : {}),
    ...(metrics.ttfaMs !== undefined ? { ttfaMs: metrics.ttfaMs } : {}),
    ...(metrics.audioSeconds !== undefined ? { audioSeconds: metrics.audioSeconds } : {}),
    ...(metrics.characters !== undefined ? { characters: metrics.characters } : {}),
    ...((metrics.sampleRate ?? blob.sampleRate) !== undefined ? { sampleRate: metrics.sampleRate ?? blob.sampleRate } : {}),
    ...((metrics.format ?? blob.format) ? { format: metrics.format ?? blob.format } : {}),
    ...(metrics.device ? { device: metrics.device } : {}),
  };
  out.push('model.response', start + latency, response, 'tts');
  out.push('run.completed', start + latency, { status: 'COMPLETED', durationMs: latency });
  const trace = foldRunTrace(out.events, { runId: options.runId, kind: 'tts', callKind: 'tts' });
  const node = trace.spans['node:tts'];
  if (node) node.name = 'Text to speech';
  return trace;
}

/** The frozen `GET admin/audio/transcription-jobs/:id/detail` shape (README "ASR detail"). */
export interface TranscriptionJobDetail {
  jobId: string;
  status: string;
  agentSlug?: string;
  agentVersionId?: string;
  queuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  queueWaitMs?: number;
  processingMs?: number;
  audio?: { durationSeconds?: number; sampleRate?: number; vadApplied?: boolean; denoiseApplied?: boolean; diarizationApplied?: boolean };
  language?: { code: string; probability?: number };
  wordCount?: number;
  charCount?: number;
  servedBy?: { chainIndex: number; source: 'primary' | 'fallback'; modelSlug?: string; provider?: string; engine?: string };
  retryCount: number;
  maxRetries: number;
  segments: Array<{ start: number; end: number; speakerId?: string; text: string | null; words?: Array<{ word: string; start: number; end: number; confidence?: number }> }> | null;
  masked: boolean;
  payload: 'present' | 'expired' | 'absent';
}

/** An ASR job detail → queue wait + one transcription call. Masked text stays masked (`text: null`). */
export function fromTranscriptionJobDetail(detail: TranscriptionJobDetail): RunTrace {
  const queued = Date.parse(detail.queuedAt);
  const startedAt = detail.startedAt ? Date.parse(detail.startedAt) : undefined;
  const completedAt = detail.completedAt ? Date.parse(detail.completedAt) : undefined;
  const status = String(detail.status).toUpperCase();
  const out = new EnvelopeWriter(detail.jobId);
  out.push('run.started', queued, { kind: 'agent', slug: detail.agentSlug ?? 'transcription', versionNumber: 0 });
  const nodeId = 'asr';
  if (startedAt !== undefined) {
    out.push('node.started', startedAt, { kind: 'asr', label: 'Speech to text', attempt: detail.retryCount + 1 }, nodeId);
    const served = detail.servedBy;
    const provider = served?.provider ?? '';
    const model = served?.modelSlug ?? served?.engine ?? '';
    const attempt = (served?.chainIndex ?? 0) + 1;
    out.push('model.request', startedAt, { provider, model, attempt, fallback: served?.source === 'fallback', stream: false }, nodeId);
    const end = completedAt ?? (detail.processingMs !== undefined ? startedAt + detail.processingMs : undefined);
    if (end !== undefined) {
      const outputs: Record<string, unknown> = {
        segments: detail.segments,
        ...(detail.language ? { language: detail.language } : {}),
        ...(detail.audio ? { audio: detail.audio } : {}),
        ...(detail.wordCount !== undefined ? { wordCount: detail.wordCount } : {}),
        ...(detail.charCount !== undefined ? { charCount: detail.charCount } : {}),
      };
      for (const [field, value] of Object.entries(outputs)) out.push('output.data', end, { field, value }, nodeId);
      const failed = status === 'FAILED';
      out.push(
        'model.response',
        end,
        { attempt, provider, model, outcome: failed ? 'error' : status === 'CANCELLED' ? 'cancelled' : 'ok', latencyMs: detail.processingMs ?? Math.max(0, end - startedAt), ...(failed ? { errorCode: 'TRANSCRIPTION_FAILED' } : {}) },
        nodeId,
      );
      out.push(failed ? 'node.failed' : 'node.completed', end, failed ? { durationMs: Math.max(0, end - startedAt), error: { code: 'TRANSCRIPTION_FAILED' } } : { status: 'COMPLETED', durationMs: Math.max(0, end - startedAt) }, nodeId);
    }
  }
  const endAt = completedAt ?? startedAt ?? queued;
  const duration = Math.max(0, endAt - queued);
  if (status === 'COMPLETED') out.push('run.completed', endAt, { status: 'COMPLETED', durationMs: duration });
  else if (status === 'FAILED') out.push('run.failed', endAt, { status: 'FAILED', durationMs: duration, error: { code: 'TRANSCRIPTION_FAILED', message: 'The transcription job failed' } });
  else if (status === 'CANCELLED' || status === 'CANCELED') out.push('run.cancelled', endAt, { status: 'CANCELED', durationMs: duration });

  const trace = foldRunTrace(out.events, { runId: detail.jobId, kind: 'asr', callKind: 'asr' });
  const wait = detail.queueWaitMs ?? (startedAt !== undefined ? Math.max(0, startedAt - queued) : undefined);
  if (wait !== undefined) {
    trace.queueWaitMs = wait;
    const queue: Span = { id: 'queue', parentId: 'run', kind: 'queue', name: 'Queue wait', status: startedAt !== undefined ? 'ok' : spanStatusOfRun(trace.status), startMs: 0, endMs: wait, durationMs: wait, seqs: [1], children: [] };
    trace.spans.queue = queue;
    trace.spans.run!.children.unshift('queue');
  }
  return trace;
}
