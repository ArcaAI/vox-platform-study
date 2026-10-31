import { createHash } from 'node:crypto';
import { ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ClsService } from 'nestjs-cls';
import {
  IRedisCacheService,
  TenantSettingsService,
  WORKFLOW_RUNS_AGENT_RUN_MAX_SECONDS_KEY,
  WORKFLOW_RUNS_DEFAULTS,
  WORKFLOW_RUNS_EVENT_RETENTION_HOURS_KEY,
  WORKFLOW_RUNS_TERMINAL_CHECK_SECONDS_KEY,
  readPersistedRunResult,
  principalScopedIdempotencyKey,
  readRunStartedBy,
  RUN_STARTED_BY_KEY,
  AGENT_RUN_GUARDRAIL_KEY,
  AGENT_RUN_METRICS_KEY,
  AGENT_RUN_SOURCE_KEY,
  agentRunGuardrailRecord,
  inlineRunResultWithInput,
  type AgentRunSource,
  type PersistedRunResult,
  type RunMetricsResponse,
  type RunPrincipal,
} from '@arcaai/applications';
import { WorkflowRunEntity, WorkflowRunFactory, WorkflowRunKind, WorkflowRunRepository, WorkflowRunStatus, generateId } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import {
  AGENT_RUN_NODE_ID,
  RUN_RESULT_INLINE_MAX_BYTES,
  runErrorMessage,
  type RunError,
  type RunEventType,
  type RunSnapshot,
  type RunStatus,
  type RunTokens,
} from '@arcaai/async-contract';
import { AgentRunEventStream, deterministicAgentRunId } from './agent-run.events';
import { AgentRunStreamFailedError, agentRunGuardrailBlock } from './agent-run-guardrail';
import { isRelayableGuardrailNotice } from '../streaming/text-proxy.guardrail-relay';

export type AgentRunTask = 'TEXT_GENERATION' | 'NAMED_ENTITY_RECOGNITION';

/**
 * One agent run as the routes answer it — a READ of the `WorkflowRun` row (`kind = AGENT`), never
 * a document of its own. `output` is the inline result while it is retained; `result` is what the
 * row's `resultRef` means (`inline`, or the OD-25 `expired` tombstone), `null` when there is none.
 */
export interface AgentRunState {
  runId: string;
  tenantId: string;
  slug: string;
  agentVersionId: string;
  versionNumber: number;
  task: AgentRunTask | null;
  status: RunStatus;
  createdAt: string;
  endedAt: string | null;
  durationMs: number | null;
  /** The agent's output (`{ text }` / `{ entities }`) once COMPLETED and retained; `null` otherwise. */
  output: Record<string, unknown> | null;
  result: PersistedRunResult | null;
  /** The PUBLIC error of a FAILED / TIMED_OUT run (fixed label, no detail). */
  error: RunError | null;
  /** sha-256 of the canonical request body, when the run was started with an `Idempotency-Key`. */
  bodyHash: string | null;
  /**
   * TASK-1038 OD-35 — the principal that started the run (`_metadata.startedBy`); every read of
   * the run is bound to it. `null` on a row written before OD-35.
   */
  startedBy: RunPrincipal | null;
}

/**
 * TASK-1086 — how the call was screened: the warn / unverified notices it raised (PHI-free
 * `GuardrailNotice` v1), and the block's own code when the guardrail stopped it.
 */
export interface AgentRunGuardrailOutcome {
  notices: Record<string, unknown>[];
  blockedCode: string | null;
}

/**
 * TASK-1114 — what the run's ONE model call targets, when the executor's owner knows it before the
 * call (the resolved agent). Optional: without it the run names the model from the settle-time
 * metrics, and a call that settles with neither emits no model events rather than invent one.
 */
export interface AgentRunModelTarget {
  provider: string;
  model: string;
  stream?: boolean;
  parameters?: { temperature?: number; maxTokens?: number };
  connectionId?: string;
  fundingTier?: 'byok' | 'platform';
}

/** TASK-1114 — settle-time facts of the call that `metrics` does not carry (finish reason, the NER runtime). */
export interface AgentRunCallFacts {
  provider?: string | null;
  model?: string | null;
  finishReason?: string | null;
  requestId?: string | null;
  connectionId?: string | null;
  fundingTier?: 'byok' | 'platform' | null;
  inferenceMs?: number | null;
  device?: string | null;
  modelVersion?: string | null;
}

/** What one execution of the agent produced. */
export interface AgentRunOutcome {
  output: Record<string, unknown>;
  tokens: RunTokens;
  /** TASK-1083 / TASK-1086 — server-measured metrics, persisted on the run row for the history. */
  metrics?: RunMetricsResponse | null;
  /** TASK-1086 — `null`/absent for a task the guardrail does not screen (NER). */
  guardrail?: AgentRunGuardrailOutcome | null;
  /** TASK-1114 — the call's own facts for the admin `model.response`; never persisted, never public. */
  call?: AgentRunCallFacts | null;
}

/**
 * TASK-1086 — where an executor hands the run what it produces WHILE it runs. `textDelta` appends one
 * `output.text.delta` (field `text`) at once, in order — the token frames of a streamed generation.
 * A piece handed over after the run left RUNNING (cancelled, timed out) is dropped.
 */
export interface AgentRunSink {
  textDelta(text: string): void;
}

/**
 * Runs the agent once. Supplied by the controller, which owns the metering of the call it makes.
 * TASK-1038 E2 (fix 4, R2) — `signal` aborts when the run is cancelled or reaches its ceiling; the
 * executor passes it to the model call so in-flight work actually stops.
 */
export type AgentRunExecutor = (signal: AbortSignal, sink: AgentRunSink) => Promise<AgentRunOutcome>;

export interface StartAgentRunInput {
  tenantId: string;
  slug: string;
  agentVersionId: string;
  versionNumber: number;
  task: AgentRunTask;
  body: unknown;
  idempotencyKey?: string;
  /**
   * TASK-1038 OD-35 — who is starting the run (the API key, the service account, or the human of
   * a JWT). Recorded on the row, and it scopes `idempotencyKey`: two principals sending the same
   * key start two runs.
   */
  principal?: RunPrincipal | null;
  /** TASK-1086 — a console TEST run (`runKind=test`): recorded with `isSandbox = true`. */
  test?: boolean;
  /** TASK-1114 — the model call's target, when known before it starts (see {@link AgentRunModelTarget}). */
  model?: AgentRunModelTarget;
  execute: AgentRunExecutor;
}

/** TASK-1086 — how a synchronous invocation ended, for {@link AgentRunService.record}. */
export type RecordedAgentRunOutcome =
  | {
      status: 'COMPLETED' | 'CANCELED';
      output?: Record<string, unknown> | null;
      metrics?: RunMetricsResponse | null;
      guardrail?: AgentRunGuardrailOutcome | null;
    }
  | { status: 'FAILED'; error: unknown; metrics?: RunMetricsResponse | null; guardrail?: AgentRunGuardrailOutcome | null };

/** TASK-1086 — one synchronous invocation (`POST /agents/:slug/invocations`), written to the run ledger once it ended. */
export interface RecordAgentRunInput {
  tenantId: string;
  slug: string;
  agentVersionId: string;
  versionNumber: number;
  task: AgentRunTask;
  body: unknown;
  principal: RunPrincipal | null;
  test?: boolean;
  startedAt: Date;
  outcome: RecordedAgentRunOutcome;
}

/** The run resource's links (OD-26) — the same four on every answer about a run. */
export function agentRunLinks(slug: string, runId: string): { self: string; events: string; result: string; cancel: string } {
  const self = `/api/v1/agents/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}`;
  return { self, events: `${self}/events`, result: `${self}/result`, cancel: `${self}/cancel` };
}

/** Deterministic JSON (sorted keys) — what the idempotency body hash is taken over. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function agentRunBodyHash(body: unknown): string {
  return createHash('sha256')
    .update(stableJson(body ?? {}), 'utf8')
    .digest('hex');
}

/**
 * The fixed-label error code for a failed execution (protocol v2 §8): never the exception's own
 * text, which may echo a model error or a patient value.
 */
export function agentRunErrorCode(error: unknown): string {
  // TASK-1086 — a guardrail block is named as one; it used to surface as `INPUT_INVALID`.
  if (agentRunGuardrailBlock(error)) return 'GUARDRAIL_BLOCKED';
  if (error instanceof AgentRunStreamFailedError) return error.upstreamCode === 'RATE_LIMITED' ? 'MODEL_UNAVAILABLE' : 'MODEL_ERROR';
  if (error instanceof HttpException) {
    const status = error.getStatus();
    const response = error.getResponse();
    const code = typeof response === 'object' && response !== null ? (response as { code?: unknown }).code : undefined;
    if (code === 'PROMPT_VARIABLE_UNRESOLVED') return 'PROMPT_VARIABLE_UNRESOLVED';
    if (code === 'AGENT_CONNECTION_UNAVAILABLE' || code === 'AGENT_MODEL_WIRE_ID_MISSING') return 'PROVIDER_NOT_CONFIGURED';
    if (status === 504) return 'RUN_TIMED_OUT';
    if (status === 502 || status === 503) return 'MODEL_UNAVAILABLE';
    if (status === 413) return 'PAYLOAD_TOO_LARGE';
    if (status >= 400 && status < 500) return 'INPUT_INVALID';
    return 'MODEL_ERROR';
  }
  return 'INTERNAL_ERROR';
}

const TERMINAL: ReadonlySet<string> = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'TIMED_OUT']);

/** A terminal write re-reads after an OCC conflict at most this many times in total. */
const TRANSITION_ATTEMPTS = 3;

/** Stale AGENT rows one sweep reads; a larger backlog finishes on the next sweep (every minute). */
export const AGENT_RUN_SWEEP_PAGE = 500;

/** Why an in-flight execution was aborted. */
type AbortReason = 'cancelled' | 'timeout';

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// TASK-1114 OD-6 — the admin debug events of the run's one model call
// ---------------------------------------------------------------------------------------------

/**
 * The CLS keys shared with `ComposedPromptRecorder`
 * (`packages/applications/src/services/composed-prompt/composed-prompt.recorder.ts`,
 * `COMPOSED_PROMPT_ID_CLS_KEY` / `COMPOSED_PROMPT_OBSERVER_CLS_KEY`). Local copies until the gateway
 * builds against an `@arcaai/applications` that exports them — then import them.
 */
export const AGENT_RUN_COMPOSED_PROMPT_ID_CLS_KEY = 'composedPromptId';
export const AGENT_RUN_COMPOSED_PROMPT_OBSERVER_CLS_KEY = 'composedPromptObserver';

/**
 * The frozen W1 `model.response` data (TASK-1114 README, "Frozen W1 contract"). A LOCAL type until
 * `@arcaai/async-contract` carries `model.response` (lane L-PROTO); then this is that type.
 */
export interface AgentRunModelResponseData {
  attempt: number;
  provider: string;
  model: string;
  connectionId?: string;
  fundingTier?: 'byok' | 'platform';
  outcome: 'ok' | 'error' | 'cancelled';
  errorCode?: string;
  finishReason?: string;
  ttftMs?: number;
  latencyMs: number;
  tokens?: { in: number; out: number };
  costEstimate?: { amount: number; currency: string };
  requestId?: string;
  composedPromptId?: string;
  device?: string;
  inferenceMs?: number;
  modelVersion?: string;
}

/** Not yet in the resolved contract's `RunEventType` union (see {@link AgentRunModelResponseData}). */
const MODEL_RESPONSE_EVENT = 'model.response' as RunEventType;

/** What the recorder's observer is told — ids and sizes only, never a message. */
interface ComposedPromptObservation {
  id: string;
  systemChars: number;
  userChars: number;
}

function isComposedPromptObservation(value: unknown): value is ComposedPromptObservation {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string' && value.id.length > 0 && Number.isSafeInteger(value.systemChars) && Number.isSafeInteger(value.userChars);
}

function nonEmpty(value: string | null | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function wholeMs(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

type CallSettle = { outcome: 'ok'; result: AgentRunOutcome } | { outcome: 'error'; errorCode: string } | { outcome: 'cancelled' };

/** Appends one admin event of the call behind the run's token frames; `key` scopes its dedupe key. */
type CallEventSink = (type: RunEventType, data: Record<string, unknown>, key: string) => Promise<void>;

/**
 * The run's ONE model call as admin events (`attempt: 1`; an agent run has no retry of its own):
 * - `prompt.composed` when the gateway recorder accepted the composed prompt under this call's
 *   `composedPromptId` (sizes and the id only — the content is read through the audited Prompt
 *   Inspector, `GET admin/composed-prompts/:id`);
 * - `model.request` once provider AND model are known (the declared target, else the settle-time
 *   metrics);
 * - `model.response` exactly once, at settle (ok, error or cancelled). A call that settles with no
 *   nameable provider or model emits neither model event: nothing is invented.
 * Every event carries a dedupe key, so a duplicate attempt to append one is a no-op.
 */
class AgentRunCallTrace {
  readonly composedPromptId = generateId();
  private composed: ComposedPromptObservation | null = null;
  private requested = false;
  private settled = false;
  private streamed = false;
  private readonly startedAt = Date.now();

  constructor(
    private readonly task: AgentRunTask,
    private readonly target: AgentRunModelTarget | undefined,
    private readonly emit: CallEventSink,
  ) {}

  /** Before the call: a call with no prompt to compose (NER) announces its declared target now. */
  begin(): void {
    if (this.task === 'NAMED_ENTITY_RECOGNITION' && this.target) this.request(this.target.provider, this.target.model);
  }

  /** The recorder's observer — synchronous, at egress. Never throws (the recorder swallows anyway). */
  readonly observe = (observation: unknown): void => {
    if (this.settled || this.composed || !isComposedPromptObservation(observation)) return;
    this.composed = observation;
    void this.emit(
      'prompt.composed',
      {
        // The gateway's composed SYSTEM message is the agent's instruction (with the platform's own
        // pieces folded in); the USER message is the data. Sizes only.
        layers: [
          { name: 'instruction', chars: observation.systemChars },
          { name: 'data', chars: observation.userChars },
        ],
        charsTotal: observation.systemChars + observation.userChars,
        selected: [],
        excluded: [],
        blocks: [],
        composedPromptId: observation.id,
      },
      'prompt:composed',
    );
    if (this.target) this.request(this.target.provider, this.target.model);
  };

  textStreamed(): void {
    this.streamed = true;
  }

  /** The call settled. The first settle wins; any later one (cancel racing the executor) is a no-op. */
  settle(how: CallSettle): Promise<void> {
    if (this.settled) return Promise.resolve();
    this.settled = true;
    const result = how.outcome === 'ok' ? how.result : null;
    const metrics = result?.metrics ?? null;
    const facts = result?.call ?? null;
    // Who SERVED the call (TEXT may have fallen back) before who was asked.
    const provider = nonEmpty(metrics?.provider) ?? nonEmpty(facts?.provider) ?? this.target?.provider;
    const model = nonEmpty(metrics?.model) ?? nonEmpty(facts?.model) ?? this.target?.model;
    if (!provider || !model) return Promise.resolve();
    this.request(this.target?.provider ?? provider, this.target?.model ?? model);
    const connectionId = nonEmpty(facts?.connectionId) ?? this.target?.connectionId;
    const fundingTier = facts?.fundingTier ?? this.target?.fundingTier;
    const finishReason = nonEmpty(facts?.finishReason);
    const requestId = nonEmpty(facts?.requestId);
    const ttftMs = wholeMs(metrics?.ttftMs);
    const ner = this.task === 'NAMED_ENTITY_RECOGNITION';
    const inferenceMs = ner ? wholeMs(facts?.inferenceMs) : undefined;
    const device = ner ? nonEmpty(facts?.device) : undefined;
    const modelVersion = ner ? nonEmpty(facts?.modelVersion) : undefined;
    const cost = metrics?.costEstimate;
    const data: AgentRunModelResponseData = {
      attempt: 1,
      provider,
      model,
      ...(connectionId ? { connectionId } : {}),
      ...(fundingTier ? { fundingTier } : {}),
      outcome: how.outcome,
      ...(how.outcome === 'error' ? { errorCode: how.errorCode } : {}),
      ...(finishReason ? { finishReason } : {}),
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      latencyMs: wholeMs(metrics?.latencyMs) ?? Math.max(0, Date.now() - this.startedAt),
      // A token count is a TEXT call's; a NER run reports none (its `{0,0}` is not a measurement).
      ...(result && !ner ? { tokens: { in: result.tokens.in, out: result.tokens.out } } : {}),
      ...(cost && typeof cost.amount === 'number' && nonEmpty(cost.currency)
        ? { costEstimate: { amount: cost.amount, currency: cost.currency } }
        : {}),
      ...(requestId ? { requestId } : {}),
      ...(this.composed ? { composedPromptId: this.composed.id } : {}),
      ...(device ? { device } : {}),
      ...(inferenceMs !== undefined ? { inferenceMs } : {}),
      ...(modelVersion ? { modelVersion } : {}),
    };
    return this.emit(MODEL_RESPONSE_EVENT, data as unknown as Record<string, unknown>, 'model:response');
  }

  private request(provider: string, model: string): void {
    if (this.requested) return;
    this.requested = true;
    const parameters = this.target?.parameters;
    void this.emit(
      'model.request',
      {
        provider,
        model,
        attempt: 1,
        fallback: false,
        stream: this.target?.stream ?? this.streamed,
        ...(parameters && Object.keys(parameters).length > 0 ? { parameters } : {}),
      },
      'model:request',
    );
  }
}

/** The row → the run as the routes answer it. */
export function agentRunStateOf(entity: WorkflowRunEntity): AgentRunState {
  const meta: Record<string, unknown> = entity.metaData ?? {};
  const result = readPersistedRunResult(entity.resultRef);
  const status = String(entity.status) as RunStatus;
  const code = entity.firstErrorCode;
  const task = meta.agentTask;
  const bodyHash = meta.requestBodyHash;
  return {
    runId: entity.runId,
    tenantId: entity.tenantId,
    slug: entity.agentSlug ?? '',
    agentVersionId: entity.agentVersionId ?? '',
    versionNumber: entity.agentVersionNumber ?? 0,
    task: task === 'TEXT_GENERATION' || task === 'NAMED_ENTITY_RECOGNITION' ? task : null,
    status,
    createdAt: entity.startedAt.toISOString(),
    endedAt: entity.endedAt ? entity.endedAt.toISOString() : null,
    durationMs: entity.durationMs ?? null,
    output: result?.kind === 'inline' && isRecord(result.value) ? result.value : null,
    result,
    error: code && (status === 'FAILED' || status === 'TIMED_OUT') ? { code, message: runErrorMessage(code) } : null,
    bodyHash: typeof bodyHash === 'string' ? bodyHash : null,
    startedBy: readRunStartedBy(meta),
  };
}

/**
 * TASK-1038 OD-26 — `POST /agents/:slug/runs`: an agent invocation as a RUN.
 *
 * Start returns at once with `{ runId, status, links }`; the call executes in the background and
 * its outcome is read by polling (`GET …/runs/:runId`, `…/result`) or by following the run's v2
 * event stream (`…/events`). The events go through the ONE run sequencer, so a client resumes and
 * detects loss exactly as on a workflow run; an agent run has one step, `nodeId: 'agent'`
 * (`AGENT_RUN_NODE_ID`).
 *
 * The run's STATE and RESULT are a Postgres row of the run read model (`WorkflowRun`,
 * `kind = AGENT`, anchored at `agent-run-<runId>`; lane B6a), so a run outlives a restart and its
 * output is the A2-purgeable `resultRef = { kind: 'inline', value }` — expired after
 * `workflowRuns.resultRetentionDays` by `WorkflowRunResultRetentionService` like any workflow
 * result. Redis carries only the event stream (`AgentRunEventStream`), best effort.
 *
 * Idempotency: with an `Idempotency-Key` the run id is DERIVED from `(tenant, slug, key)`, and the
 * row's unique key `(tenantId, sessionId, runId)` admits ONE start: a concurrent or later start of
 * the same key finds (or collides with) that row. The same key with the same body joins the run it
 * started; the same key with a DIFFERENT body is a 409 — the caller is reusing a key for a second
 * intent. The body hash rides in the row's `_metadata`.
 *
 * Cancel is idempotent and races completion through the row's `_version` compare-and-set:
 * whichever lands first decides the terminal status.
 *
 * TASK-1038 E2 (fix 4, R2) — every run is BOUNDED and cancel STOPS work:
 * - the executor gets an `AbortSignal`, which the model call carries. A cancel aborts it at once
 *   on the instance executing the run; any other instance's cancel is noticed at the executing
 *   instance's next status re-check (`workflowRuns.streamTerminalCheckSeconds`). Whatever the
 *   provider already spent is still metered by the caller when it reports usage;
 * - a run still executing at `workflowRuns.agentRunMaxSeconds` (platform-only) is aborted and ends
 *   TIMED_OUT (`RUN_TIMED_OUT`);
 * - `sweepStaleRuns` (every minute) moves a `kind = AGENT` row left RUNNING past that ceiling by a
 *   process that is gone to TIMED_OUT, with `node.failed` + `run.failed` on its stream.
 */
@Injectable()
export class AgentRunService {
  private readonly logger = new Logger(AgentRunService.name);
  readonly events: AgentRunEventStream;
  /** The runs THIS instance is executing, by runId — what a cancel or the ceiling aborts. */
  private readonly inFlight = new Map<string, AbortController>();
  /** TASK-1114 — the model call THIS instance is making for a run, so a cancel here can settle it. */
  private readonly inFlightCalls = new Map<string, AgentRunCallTrace>();
  now: () => Date = () => new Date();

  constructor(
    private readonly runs: WorkflowRunRepository,
    @Optional() @Inject(IRedisCacheService) redis?: IRedisCacheService,
    @Optional() private readonly settings?: TenantSettingsService,
    // TASK-1114 — scopes `composedPromptId` to one invocation. Absent ⇒ no composed-prompt link.
    @Optional() private readonly cls?: ClsService,
  ) {
    this.events = new AgentRunEventStream(redis);
  }

  /**
   * TASK-1038 E2 (fix 10) — the run an `Idempotency-Key` already started, JOINED, or `null` when the
   * key has started nothing. The controller asks this BEFORE its prechecks (validation, quota,
   * spend): a retry of an accepted request must reach its run, never a meter it already passed.
   * A different body under the key is the 409 `IDEMPOTENCY_KEY_REUSED`.
   */
  async joinExisting(input: {
    tenantId: string;
    slug: string;
    idempotencyKey: string;
    body: unknown;
    principal?: RunPrincipal | null;
  }): Promise<AgentRunState | null> {
    const runId = deterministicAgentRunId(input.tenantId, input.slug, principalScopedIdempotencyKey(input.principal ?? null, input.idempotencyKey));
    const existing = await this.runs.findAgentRun(input.tenantId, runId);
    return existing ? this.join(existing, input.slug, agentRunBodyHash(input.body)) : null;
  }

  /**
   * TASK-1038 E2 (fix 8) — the §6.1 terminal backstop on THIS run's stream (agent runs own their
   * stream, so the gateway closes it with the run's own retention). Best effort.
   */
  async closeStreamAfterTerminal(runId: string): Promise<void> {
    if (!this.events.available()) return;
    try {
      await this.events.closeAfterTerminal(runId, this.eventRetentionSeconds());
    } catch (error) {
      this.logger.warn({ message: 'Agent run stream could not be closed', runId, error: error instanceof Error ? error.message : String(error) });
    }
  }

  async start(input: StartAgentRunInput): Promise<{ state: AgentRunState; created: boolean }> {
    const bodyHash = input.idempotencyKey !== undefined ? agentRunBodyHash(input.body) : null;
    const principal = input.principal ?? null;
    const runId =
      input.idempotencyKey !== undefined
        ? deterministicAgentRunId(input.tenantId, input.slug, principalScopedIdempotencyKey(principal, input.idempotencyKey))
        : generateId();

    if (bodyHash !== null) {
      const existing = await this.runs.findAgentRun(input.tenantId, runId);
      if (existing) return { state: this.join(existing, input.slug, bodyHash), created: false };
    }

    const entity = WorkflowRunFactory.CreateAgentRun({
      tenantId: input.tenantId,
      runId,
      agentSlug: input.slug,
      agentVersionId: input.agentVersionId,
      agentVersionNumber: input.versionNumber,
      startedAt: new Date(),
      metaData: {
        agentTask: input.task,
        ...(bodyHash !== null ? { requestBodyHash: bodyHash } : {}),
        ...(principal ? { [RUN_STARTED_BY_KEY]: principal } : {}),
        [AGENT_RUN_SOURCE_KEY]: 'run' satisfies AgentRunSource,
      },
    });
    // TASK-1086 — the run LEDGER: the input rides inside `resultRef` (beside the output once there
    // is one) so the OD-25 purge expires both; a test run is a sandbox row.
    entity.resultRef = inlineRunResultWithInput(null, input.body ?? {}) as never;
    if (input.test) entity.isSandbox = true;
    let saved: WorkflowRunEntity;
    try {
      saved = await this.runs.create(entity);
    } catch (error) {
      // Lost the race for this key's row to a concurrent start: join (or refuse) that one.
      if (bodyHash !== null && isUniqueViolation(error)) {
        const existing = await this.runs.findAgentRun(input.tenantId, runId);
        if (existing) return { state: this.join(existing, input.slug, bodyHash), created: false };
      }
      throw error;
    }

    const state = agentRunStateOf(saved);
    await this.safeAppend({
      runId,
      type: 'run.started',
      ts: state.createdAt,
      data: { kind: 'agent', slug: input.slug, versionNumber: input.versionNumber, mode: 'async' },
      dedupeKey: `wf:run:${runId}:started`,
    });
    await this.safeAppend({
      runId,
      type: 'node.started',
      ts: new Date().toISOString(),
      nodeId: AGENT_RUN_NODE_ID,
      data: { kind: 'core.agent', label: input.slug, attempt: 1 },
      dedupeKey: `wf:run:${runId}:node:${AGENT_RUN_NODE_ID}:1:started`,
    });
    void this.execute(state, input.execute, input.body ?? {}, input.model).catch((error) =>
      this.logger.error({
        message: 'Agent run could not record its outcome',
        runId,
        agentSlug: input.slug,
        error: error instanceof Error ? error.name : 'unknown',
      }),
    );
    return { state, created: true };
  }

  /** The run, by id, within the caller's tenant and this slug's lineage — else one 404. */
  async get(tenantId: string, slug: string, runId: string): Promise<AgentRunState> {
    const entity = await this.runs.findAgentRun(tenantId, runId);
    if (!entity || entity.tenantId !== tenantId || entity.agentSlug !== slug) throw new NotFoundException('Agent run not found');
    return agentRunStateOf(entity);
  }

  /**
   * TASK-1114 — the run as the ADMIN TRACE needs it (`GET admin/workflow-runs/:runId/trace/stream`):
   * by id within `tenantId` only (any slug — the trace is addressed by run id), `null` when this
   * tenant has no such agent run. The caller has already passed the trace's audience check.
   */
  async findTraceableRun(
    tenantId: string,
    runId: string,
  ): Promise<{
    runId: string;
    slug: string;
    versionNumber: number;
    status: RunStatus;
    startedAt: string;
    endedAt: string | null;
    isSandbox: boolean;
  } | null> {
    const entity = await this.runs.findAgentRun(tenantId, runId);
    if (!entity || entity.tenantId !== tenantId) return null;
    const state = agentRunStateOf(entity);
    return {
      runId: state.runId,
      slug: state.slug,
      versionNumber: state.versionNumber,
      status: state.status,
      startedAt: state.createdAt,
      endedAt: state.endedAt,
      isSandbox: entity.isSandbox === true,
    };
  }

  /** Idempotent: a terminal run is returned as it is; a RUNNING one becomes CANCELED. */
  async cancel(tenantId: string, slug: string, runId: string): Promise<AgentRunState> {
    const state = await this.get(tenantId, slug, runId);
    if (TERMINAL.has(state.status)) return state;
    const endedAt = new Date();
    const saved = await this.transition(tenantId, runId, (entity) => {
      entity.status = WorkflowRunStatus.CANCELED;
      entity.endedAt = endedAt;
      entity.durationMs = Math.max(0, endedAt.getTime() - entity.startedAt.getTime());
    });
    if (!saved) return this.get(tenantId, slug, runId);
    // R2 — stop the model call this instance is making for it (another instance notices at its
    // next status re-check).
    const call = this.inFlightCalls.get(runId);
    this.abortInFlight(runId, 'cancelled');
    // TASK-1114 — the call settles `cancelled` BEFORE the terminal event closes the stream.
    await call?.settle({ outcome: 'cancelled' });
    const next = agentRunStateOf(saved);
    await this.safeAppend({
      runId,
      type: 'run.cancelled',
      ts: next.endedAt as string,
      data: { status: 'CANCELED', durationMs: next.durationMs as number, reason: 'cancelled' },
      dedupeKey: `wf:run:${runId}:cancelled`,
      retentionSeconds: this.eventRetentionSeconds(),
    });
    return next;
  }

  /**
   * The run's state as a `run.resync` snapshot (public plane: the agent's output is public — it
   * is the run's End-wired output by construction, one step and nothing else).
   */
  snapshotOf(state: AgentRunState, lastSeq: number): RunSnapshot {
    const nodeStatus =
      state.status === 'COMPLETED' ? 'completed' : state.status === 'RUNNING' ? 'running' : state.status === 'CANCELED' ? 'skipped' : 'failed';
    return {
      status: state.status,
      lastSeq,
      nodes: { [AGENT_RUN_NODE_ID]: { status: nodeStatus, ...(state.durationMs !== null ? { durationMs: state.durationMs } : {}) } },
      outputs: state.output ? { [AGENT_RUN_NODE_ID]: state.output } : {},
      ...(state.status === 'COMPLETED' && state.output && this.fitsInline(state.output) ? { result: { kind: 'inline', value: state.output } } : {}),
    };
  }

  /**
   * TASK-1038 E2 (fix 4, R2) — the backstop for a run nothing is executing any more (its process
   * died, its promise was lost): every `kind = AGENT` row RUNNING longer than
   * `workflowRuns.agentRunMaxSeconds` becomes TIMED_OUT (`RUN_TIMED_OUT`), with `node.failed` +
   * `run.failed` on its stream. Idempotent and safe on every instance at once: each move is the
   * row's `_version` compare-and-set out of RUNNING, and the events carry dedupe keys. Outside a
   * request the tenant-scope extension sees no CLS tenant, so the read spans tenants (the
   * retention purges' posture).
   */
  @Cron(CronExpression.EVERY_MINUTE, { name: 'agent-run-ceiling-sweep' })
  async sweep(): Promise<void> {
    await this.sweepStaleRuns().catch((error) =>
      this.logger.error({ message: 'Agent run ceiling sweep failed', error: error instanceof Error ? error.name : 'unknown' }),
    );
  }

  async sweepStaleRuns(): Promise<{ timedOut: number }> {
    const now = this.now();
    const cutoff = new Date(now.getTime() - this.maxRunSeconds() * 1000);
    const rows: WorkflowRunEntity[] = await this.runs.findAll({
      where: { kind: WorkflowRunKind.AGENT, status: WorkflowRunStatus.RUNNING, startedAt: { lt: cutoff } } as never,
      sort: [{ startedAt: 'asc' }, { id: 'asc' }],
      limit: AGENT_RUN_SWEEP_PAGE,
    });
    let timedOut = 0;
    for (const row of rows) {
      const state = agentRunStateOf(row);
      this.abortInFlight(state.runId, 'timeout');
      if (await this.fail(state, null, row.startedAt.getTime(), { code: 'RUN_TIMED_OUT', endedAt: now })) timedOut += 1;
    }
    if (timedOut > 0) this.logger.warn({ message: 'Agent runs past their ceiling were timed out', timedOut });
    return { timedOut };
  }

  // ---------------------------------------------------------------------------------------------

  /**
   * TASK-1114 — run ONE invocation with its own `composedPromptId` (and the observer that hears the
   * record) in CLS, so the gateway recorder stores the record under the id the events name. A
   * nested context: the key never outlives the invocation, and two runs never share it.
   */
  private withCallContext<T>(call: AgentRunCallTrace, work: () => Promise<T>): Promise<T> {
    const cls = this.cls;
    if (!cls) return work();
    return cls.run({ ifNested: 'inherit' }, () => {
      cls.set(AGENT_RUN_COMPOSED_PROMPT_ID_CLS_KEY, call.composedPromptId);
      cls.set(AGENT_RUN_COMPOSED_PROMPT_OBSERVER_CLS_KEY, call.observe);
      return work();
    });
  }

  private async execute(state: AgentRunState, execute: AgentRunExecutor, body: unknown, target?: AgentRunModelTarget): Promise<void> {
    const startedAt = Date.parse(state.createdAt);
    const controller = new AbortController();
    this.inFlight.set(state.runId, controller);
    // R2 — the ceiling, measured from the run's start.
    const deadline = setTimeout(() => this.abortInFlight(state.runId, 'timeout'), Math.max(0, startedAt + this.maxRunSeconds() * 1000 - Date.now()));
    // R2 — a cancel decided on ANOTHER instance: re-read the row and stop when it left RUNNING.
    const recheck = setInterval(() => void this.stopIfNoLongerRunning(state), this.recheckSeconds() * 1000);
    deadline.unref?.();
    recheck.unref?.();
    // TASK-1086 — token frames: each piece is appended the moment the executor hands it over, in
    // order (one chain), and never after the run left RUNNING here.
    let open = true;
    let streamed = false;
    let deltas: Promise<void> = Promise.resolve();
    // TASK-1114 — the call's admin events share the token frames' chain, so they land in call order.
    const call = new AgentRunCallTrace(state.task ?? 'TEXT_GENERATION', target, (type, data, key) => {
      const ts = new Date().toISOString();
      deltas = deltas.then(() =>
        this.safeAppend({
          runId: state.runId,
          type,
          ts,
          nodeId: AGENT_RUN_NODE_ID,
          data,
          dedupeKey: `wf:run:${state.runId}:node:${AGENT_RUN_NODE_ID}:1:${key}`,
        }),
      );
      return deltas;
    });
    this.inFlightCalls.set(state.runId, call);
    const sink: AgentRunSink = {
      textDelta: (text: string) => {
        if (!open || controller.signal.aborted || typeof text !== 'string' || text.length === 0) return;
        streamed = true;
        call.textStreamed();
        deltas = deltas.then(() =>
          this.safeAppend({
            runId: state.runId,
            type: 'output.text.delta',
            ts: new Date().toISOString(),
            nodeId: AGENT_RUN_NODE_ID,
            data: { field: 'text', text },
          }),
        );
      },
    };
    let outcome: AgentRunOutcome;
    try {
      call.begin();
      outcome = await this.withCallContext(call, () => execute(controller.signal, sink));
    } catch (error) {
      open = false;
      await deltas;
      const reason = controller.signal.aborted ? (controller.signal.reason as AbortReason | undefined) : undefined;
      // Cancelled (here or elsewhere): the row already says so — nothing to record, nothing to warn.
      if (reason === 'cancelled') {
        await call.settle({ outcome: 'cancelled' });
        return;
      }
      const override = reason === 'timeout' ? { code: 'RUN_TIMED_OUT' } : undefined;
      await call.settle({ outcome: 'error', errorCode: override?.code ?? agentRunErrorCode(error) });
      await this.fail(state, error, startedAt, override);
      return;
    } finally {
      open = false;
      clearTimeout(deadline);
      clearInterval(recheck);
      if (this.inFlight.get(state.runId) === controller) this.inFlight.delete(state.runId);
      if (this.inFlightCalls.get(state.runId) === call) this.inFlightCalls.delete(state.runId);
    }
    await deltas;
    await call.settle({ outcome: 'ok', result: outcome });
    const endedAt = new Date();
    const durationMs = Math.max(0, endedAt.getTime() - startedAt);
    const notices = this.relayable(outcome.guardrail?.notices);
    const saved = await this.transition(state.tenantId, state.runId, (entity) => {
      entity.status = WorkflowRunStatus.COMPLETED;
      entity.endedAt = endedAt;
      entity.durationMs = durationMs;
      // The run's result, in the shape workflow results use, so the OD-25 purge expires it — with
      // the input beside it (TASK-1086).
      entity.resultRef = inlineRunResultWithInput(outcome.output, body) as never;
      entity.metaData = {
        ...(entity.metaData ?? {}),
        ...(outcome.metrics ? { [AGENT_RUN_METRICS_KEY]: outcome.metrics } : {}),
        ...(outcome.guardrail ? { [AGENT_RUN_GUARDRAIL_KEY]: agentRunGuardrailRecord(notices, null) } : {}),
      };
    });
    if (!saved) return; // cancelled first: the output is discarded.

    const ts = endedAt.toISOString();
    const text = outcome.output.text;
    // A streaming executor already delivered the text as token frames; a blocking one delivers it here, whole.
    if (!streamed && typeof text === 'string' && text.length > 0) {
      await this.safeAppend({ runId: state.runId, type: 'output.text.delta', ts, nodeId: AGENT_RUN_NODE_ID, data: { field: 'text', text } });
    }
    for (const [field, value] of Object.entries(outcome.output)) {
      if (field === 'text') continue;
      await this.safeAppend({
        runId: state.runId,
        type: 'output.data',
        ts,
        nodeId: AGENT_RUN_NODE_ID,
        data: { field, value },
        dedupeKey: `wf:run:${state.runId}:node:${AGENT_RUN_NODE_ID}:1:output:${field}`,
      });
    }
    await this.safeAppend({
      runId: state.runId,
      type: 'node.completed',
      ts,
      nodeId: AGENT_RUN_NODE_ID,
      data: { status: 'COMPLETED', durationMs, tokens: outcome.tokens },
      dedupeKey: `wf:run:${state.runId}:node:${AGENT_RUN_NODE_ID}:1:completed`,
    });
    await this.safeAppend({
      runId: state.runId,
      type: 'run.completed',
      ts,
      data: {
        status: 'COMPLETED',
        durationMs,
        tokens: outcome.tokens,
        // ≤ 64 KiB rides inline; a larger output is read from `GET …/result`, never truncated here.
        ...(this.fitsInline(outcome.output) ? { result: { kind: 'inline', value: outcome.output } } : {}),
        ...(notices.length > 0 ? { guardrailNotices: notices } : {}),
      },
      dedupeKey: `wf:run:${state.runId}:completed`,
      retentionSeconds: this.eventRetentionSeconds(),
    });
  }

  /**
   * Move the run to FAILED / TIMED_OUT and append `node.failed` + `run.failed`. `override.code`
   * replaces the code derived from `cause` (the ceiling, the sweep). `true` when THIS call decided
   * the transition.
   */
  private async fail(state: AgentRunState, cause: unknown, startedAt: number, override?: { code?: string; endedAt?: Date }): Promise<boolean> {
    // TASK-1086 — a guardrail block is `GUARDRAIL_BLOCKED`, and its notices ride on `run.failed`.
    const block = override?.code ? null : agentRunGuardrailBlock(cause);
    const notices = this.relayable(block?.notices);
    const code = override?.code ?? agentRunErrorCode(cause);
    const status = code === 'RUN_TIMED_OUT' ? WorkflowRunStatus.TIMED_OUT : WorkflowRunStatus.FAILED;
    const error: RunError = { code, message: runErrorMessage(code) };
    const endedAt = override?.endedAt ?? new Date();
    const durationMs = Math.max(0, endedAt.getTime() - startedAt);
    this.logger.warn({
      message: 'Agent run failed',
      runId: state.runId,
      agentSlug: state.slug,
      code,
      error: cause instanceof Error ? cause.name : 'unknown',
    });
    const saved = await this.transition(state.tenantId, state.runId, (entity) => {
      entity.status = status;
      entity.endedAt = endedAt;
      entity.durationMs = durationMs;
      // The fixed-label code only — the public message is `runErrorMessage(code)`; never the cause.
      entity.firstErrorCode = code;
      entity.failedNodeCount = 1;
      if (block) entity.metaData = { ...(entity.metaData ?? {}), [AGENT_RUN_GUARDRAIL_KEY]: agentRunGuardrailRecord(notices, block.code ?? code) };
    });
    if (!saved) return false;
    const ts = endedAt.toISOString();
    await this.safeAppend({
      runId: state.runId,
      type: 'node.failed',
      ts,
      nodeId: AGENT_RUN_NODE_ID,
      data: { durationMs, error: { ...error, nodeId: AGENT_RUN_NODE_ID }, attempt: 1, willRetry: false },
      dedupeKey: `wf:run:${state.runId}:node:${AGENT_RUN_NODE_ID}:1:failed`,
    });
    await this.safeAppend({
      runId: state.runId,
      type: 'run.failed',
      ts,
      data: { status, durationMs, error, ...(notices.length > 0 ? { guardrailNotices: notices } : {}) },
      dedupeKey: `wf:run:${state.runId}:failed`,
      retentionSeconds: this.eventRetentionSeconds(),
    });
    return true;
  }

  /**
   * TASK-1086 — write one synchronous invocation (`POST /agents/:slug/invocations`) to the run
   * ledger: ONE terminal `kind = AGENT` row, the same shape a run leaves (input and output in
   * `resultRef`, source / metrics / guardrail in `_metadata`, `isSandbox` for a test), so the
   * history lists both. No stream events — the caller already had its answer. Best effort: answers
   * the new run id, or `null` when the write failed (logged, never thrown — an invocation that
   * succeeded must not fail over its record).
   */
  async record(input: RecordAgentRunInput): Promise<string | null> {
    try {
      const runId = generateId();
      const endedAt = new Date();
      const { outcome } = input;
      const failed = outcome.status === 'FAILED';
      const block = failed ? agentRunGuardrailBlock(outcome.error) : null;
      const code = failed ? agentRunErrorCode(outcome.error) : null;
      const notices = this.relayable([...(outcome.guardrail?.notices ?? []), ...(block?.notices ?? [])]);
      const guardrail = block
        ? agentRunGuardrailRecord(notices, block.code ?? 'GUARDRAIL_BLOCKED')
        : outcome.guardrail
          ? agentRunGuardrailRecord(notices, outcome.guardrail.blockedCode)
          : null;
      const entity = WorkflowRunFactory.CreateAgentRun({
        tenantId: input.tenantId,
        runId,
        agentSlug: input.slug,
        agentVersionId: input.agentVersionId,
        agentVersionNumber: input.versionNumber,
        startedAt: input.startedAt,
        metaData: {
          agentTask: input.task,
          ...(input.principal ? { [RUN_STARTED_BY_KEY]: input.principal } : {}),
          [AGENT_RUN_SOURCE_KEY]: 'invocation' satisfies AgentRunSource,
          ...(outcome.metrics ? { [AGENT_RUN_METRICS_KEY]: outcome.metrics } : {}),
          ...(guardrail ? { [AGENT_RUN_GUARDRAIL_KEY]: guardrail } : {}),
        },
      });
      entity.status = failed ? WorkflowRunStatus.FAILED : outcome.status === 'CANCELED' ? WorkflowRunStatus.CANCELED : WorkflowRunStatus.COMPLETED;
      entity.endedAt = endedAt;
      entity.durationMs = Math.max(0, endedAt.getTime() - input.startedAt.getTime());
      entity.resultRef = inlineRunResultWithInput(failed ? null : (outcome.output ?? null), input.body ?? {}) as never;
      if (failed) {
        entity.firstErrorCode = code;
        entity.failedNodeCount = 1;
      }
      if (input.test) entity.isSandbox = true;
      await this.runs.create(entity);
      return runId;
    } catch (error) {
      this.logger.warn({
        message: 'Agent invocation could not be written to the run ledger',
        agentSlug: input.slug,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return null;
    }
  }

  /** Only notices the frozen contract accepts ride on an event or a row (a bad one would cost the terminal event). */
  private relayable(notices: readonly Record<string, unknown>[] | undefined): Record<string, unknown>[] {
    const seen = new Set<string>();
    return (notices ?? []).filter((notice) => {
      if (!isRelayableGuardrailNotice(notice)) return false;
      const id = String(notice.noticeId);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  /** Abort the execution THIS instance runs for `runId`, if any. */
  private abortInFlight(runId: string, reason: AbortReason): void {
    const controller = this.inFlight.get(runId);
    if (controller && !controller.signal.aborted) controller.abort(reason);
  }

  /** A cancel decided elsewhere: the row left RUNNING, so the call this instance makes is moot. */
  private async stopIfNoLongerRunning(state: AgentRunState): Promise<void> {
    try {
      const row = await this.runs.findAgentRun(state.tenantId, state.runId);
      if (row && row.status !== WorkflowRunStatus.RUNNING) this.abortInFlight(state.runId, 'cancelled');
    } catch {
      // swallow-ok: a failed re-read means "ask again next interval"; the ceiling still bounds the run.
    }
  }

  /** R2 — `workflowRuns.agentRunMaxSeconds` (platform). */
  private maxRunSeconds(): number {
    return this.platformWholeNumber(WORKFLOW_RUNS_AGENT_RUN_MAX_SECONDS_KEY, WORKFLOW_RUNS_DEFAULTS.agentRunMaxSeconds, 1);
  }

  /** The status re-check cadence the delivery plane already uses (`workflowRuns.streamTerminalCheckSeconds`). */
  private recheckSeconds(): number {
    return this.platformWholeNumber(WORKFLOW_RUNS_TERMINAL_CHECK_SECONDS_KEY, WORKFLOW_RUNS_DEFAULTS.streamTerminalCheckSeconds, 1);
  }

  private platformWholeNumber(key: string, fallback: number, min: number): number {
    try {
      const value = this.settings?.resolvePlatform<number>(key).value;
      return typeof value === 'number' && Number.isInteger(value) && value >= min ? value : fallback;
    } catch {
      return fallback;
    }
  }

  /**
   * Move a RUNNING run to its terminal state through the row's `_version` compare-and-set.
   * Returns the saved row when THIS call decided the transition, `null` when the run was already
   * terminal (a cancel or the completion got there first). An OCC conflict re-reads and decides
   * again — the row is only ever moved out of RUNNING once.
   */
  private async transition(tenantId: string, runId: string, apply: (entity: WorkflowRunEntity) => void): Promise<WorkflowRunEntity | null> {
    for (let attempt = 0; attempt < TRANSITION_ATTEMPTS; attempt++) {
      const entity = await this.runs.findAgentRun(tenantId, runId);
      if (!entity || entity.status !== WorkflowRunStatus.RUNNING) return null;
      apply(entity);
      try {
        return await this.runs.updateWithVersion(entity.id, entity, entity.version);
      } catch (error) {
        if (!(error instanceof OptimisticConcurrencyException)) throw error;
      }
    }
    return null;
  }

  /** An `Idempotency-Key` that already started a run: join it, or refuse a different body (409). */
  private join(existing: WorkflowRunEntity, slug: string, bodyHash: string): AgentRunState {
    const state = agentRunStateOf(existing);
    if (state.slug !== slug || state.bodyHash !== bodyHash) {
      // TASK-1038 E2 (fix 11) — no `runId`: the key's first request may be someone else's, and its
      // run id is a handle to that run. The caller learns only that the key is taken.
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This Idempotency-Key already started a run with a different request body. Use a new key for a new request.',
      });
    }
    return state;
  }

  /** Protocol v2 §6.1: the stream mirrors the run and never fails it. */
  private async safeAppend(input: Parameters<AgentRunEventStream['append']>[0]): Promise<void> {
    // No Redis: the run is still recorded (Postgres) and readable; a follower gets a resync snapshot.
    if (!this.events.available()) return;
    try {
      await this.events.append(input);
    } catch (error) {
      this.logger.warn({
        message: 'Agent run event append failed',
        runId: input.runId,
        type: input.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private fitsInline(output: Record<string, unknown>): boolean {
    return Buffer.byteLength(JSON.stringify(output), 'utf8') <= RUN_RESULT_INLINE_MAX_BYTES;
  }

  /** OD-25 — `workflowRuns.eventRetentionHours` (platform), in seconds. */
  private eventRetentionSeconds(): number {
    try {
      const value = this.settings?.resolvePlatform<number>(WORKFLOW_RUNS_EVENT_RETENTION_HOURS_KEY).value;
      const hours = typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : WORKFLOW_RUNS_DEFAULTS.eventRetentionHours;
      return hours * 3600;
    } catch {
      return WORKFLOW_RUNS_DEFAULTS.eventRetentionHours * 3600;
    }
  }
}
