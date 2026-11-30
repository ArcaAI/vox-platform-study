import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
  HttpException,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { withLogContext } from '../baseServices/logging/ambient-context';
import { ClsService } from 'nestjs-cls';
import { PassThrough, type Readable } from 'node:stream';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { jsonSchemaValueProblems } from '@arcaai/json-schema-subset';
import {
  buildPromptScope,
  PromptCompositionEmptyError,
  PromptTemplateSyntaxError,
  PromptVariableUnresolvedError,
  composeMessages,
  outputSchemaResponseFormat,
  platformRules,
  readTextAgentMessage,
  resolvedPromptVariableDeclarations,
  unresolvedPromptVariables,
  type PromptScopeVariableDeclaration,
} from '@arcaai/workflow-contract';
import type { GuardrailNotice, InferenceRetryLane, ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { TENANTLESS, internalServiceHeaders, resolveInternalAccessToken } from '../../common';
import type { IActiveUserContext } from '../../interfaces';
import { SecretsService } from '../baseServices/_meta/secrets';
import { TextRequestEnrichmentService } from '../text-request/text-request-enrichment.service';
import type { TextEgressHints } from '../text-request/text-request-enrichment.service';
import { guardrailCorrelationHeaders } from '../text-request/guardrail-correlation';
import { textGenerationNotices } from '../guardrail-notice/guardrail-generated-item';
import { COMPUTE_DEVICES, type ComputeDevice } from '../usageLedger/usage-attributes';
import type { RunMetricsResponse } from '../run-metrics/run-metrics.response';
import {
  CONTEXT_NAMESPACE_ROOT,
  soleContextKindSchema,
  unwrapSingleKindContextPayload,
  userIdentityBindingFromMarker,
  type UserIdentityBinding,
} from '../consultation-context-schema/context-schema-definition';
import { IContextUserIdentityService, extractUserIdentityName, extractUserIdentityValue, type UserIdentityNameValue } from '../user/identity';
import { agentInputBlock } from './agent-input-block';
import { platformPiecesOf } from '../text-request/system-governance';
import { promptVariableSlot, splitBindings, type PromptVariableSlot } from './agent-required-variables';
import { guardAgentPreSummary, guardPreSummaryStream, isPreSummaryAgent, preSummaryRecordsFromInput } from './pre-summary-agents';
import { resolveClinicalGuards } from '../consultation/note-composition/resolve-clinical-guards';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { textGuardrailStop } from '../consultation/live-documentation/live-guardrail';
import { INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE, chainBudgetAllows, readInferenceRetryPolicy } from './inference-policy';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from './platform-defaults-off.exception';
import { TextAgentResolverService } from './text-agent-resolver.service';
import { EligibilityGateUnavailableException } from '../ai-model/model-availability';
import { ModelUnavailableException } from '../ai-model/model-availability';
import { primaryModelOf } from './text-generation-spec';
import type { ResolvedTextCandidate } from './text-generation-spec';
import { readClinicalTaxonomy } from '../consultation/shared/resolveNerModelSelection';
import {
  textOutputLanguageStatus,
  type OutputLanguageGuardStatus,
  type OutputLanguageRequestField,
} from '../consultation/shared/output-language-guard';
import { wireModelIdOf } from './agent-wire-model';
import {
  ContextJudgeUnavailableError,
  IContextMedicalJudgeService,
  type ContextJudgeItem,
} from '../guardrail-context-judge/IContextMedicalJudgeService';

/**
 * TASK-1059 OD-8 — the SHAPE test for a caller variable that is narrative text rather than a typed
 * field: a string of at least this many whitespace-separated words, whose declaration (when the
 * template declares one) is `string`. A gender, an age, a date, a code or a one-line label is a
 * field value and is never judged on its own (judging such values alone caused the false 422s).
 */
export const CALLER_INPUT_NARRATIVE_MIN_WORDS = 5;
const MESSAGE_JUDGE_ID = 'input:message';
const variableJudgeId = (name: string) => `input:variables.${name}`;

function isNarrative(value: unknown): value is string {
  return typeof value === 'string' && value.trim().split(/\s+/).length >= CALLER_INPUT_NARRATIVE_MIN_WORDS;
}

export interface AgentTextInvocationResult {
  text: string;
  /** TASK-1150 AC-28 — the chain candidate that served. Absent when the primary did. */
  candidateKind?: string;
  provider: string | null;
  model: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null } | null;
  /**
   * TASK-957 F-2 — TEXT's own `usage_detail` block, VERBATIM.
   *
   * The flat `usage` above is the DEPRECATED two-count summary, and billing from it discards
   * everything an invoice is reconstructed from: the task id the idempotency key must derive
   * from (so a ledger row can be joined to TEXT's persisted task log), the cache-read/write and
   * reasoning split, the `endpoint_kind` the rater branches on, the BYOK flag, the connection id
   * — and, since TASK-959, `total_ms` / `engine_ms` and the vendor byte counts.
   *
   * Handed back UNPARSED on purpose: `parseTextUsageDetail` is the ONE reader of this shape and
   * it lives with the emitters. A second interpretation here would be a second thing to keep in
   * step with TEXT, and the stream path already goes through that one reader.
   *
   * `null` = TEXT sent no block (an older service, or a response that carried nothing) — the
   * caller then falls back to the counts-only builder rather than fabricating an endpoint kind.
   */
  usageDetail?: Record<string, unknown> | null;
  /**
   * TASK-957 F-3 — the guardrail call TEXT made ON THIS REQUEST'S BEHALF, same shape, verbatim.
   *
   * COGS, never a tenant line (D16): the platform mandates the screening, so it belongs in
   * per-encounter margin. Dropped entirely on this plane until now, which undercounted every
   * agent-plane guardrail call.
   */
  guardrailUsage?: Record<string, unknown> | null;
  /**
   * TASK-947 (OD-11) — which prompt fragments this call actually ran, for a composite agent;
   * `null` for the two single-body instruction forms, which have no composition to report.
   *
   * KEYS ONLY. A fragment BODY and a `when` string are both authored clinical text and can carry
   * PHI, so neither leaves the renderer — the key is what an author needs to see which branch
   * ran, and it is all telemetry ever needs.
   */
  promptFragments: { selected: string[] } | null;
  /**
   * TASK-1050 — the guardrail notices TEXT answered this generation with (`guardrail_notices`), so a
   * caller that persists the output as a NEW item can mark it (`markGeneratedItemFromNotices`).
   * Blocking mode only; `[]` when none.
   */
  guardrailNotices?: GuardrailNotice[];
  /**
   * TASK-1181 — TEXT's output-language guard verdict (`stats.output_language.status`) for a call made
   * with {@link AgentInvocationCallOptions.outputLanguage}; `null` when TEXT answered none. Blocking
   * mode only. A caller that persists the output flags it WARNED on `unresolved` (OD-3).
   */
  outputLanguageStatus?: OutputLanguageGuardStatus | null;
  /**
   * TASK-950 (decision 3, fast win) — the clinician this invocation acted FOR, as resolved from
   * the agent's frozen context schema for a MACHINE caller.
   *
   * INTERNAL, and deliberately not on `AgentTextInvocationResponse`: the caller supplied the staff
   * id, so echoing the user it maps to adds nothing but a directory lookup for anyone holding a
   * credential. Its one consumer is the gateway's usage emission, which stamps it as
   * `AiUsageEvent.doctorId` — the same durable, indexed, billing-grade column a consultation call
   * already fills.
   *
   * ABSENT means there was nothing to resolve, which `resolveContextUserIdentity` documents four
   * honest ways (human caller · no `userIdentity` marker · marker declared but no value sent ·
   * value not a string). Anything the resolver REFUSES throws instead of arriving here.
   */
  actingUserId?: string;
}

/** The `mode: 'stream'` return of {@link AgentInvocationService.invokeText}. */
export interface AgentTextStreamInvocation {
  stream: Readable;
  /** TASK-1150 AC-28 — the chain candidate that served. Absent when the primary did. */
  candidateKind?: string;
  /** Same contract as {@link AgentTextInvocationResult.actingUserId} — resolved before the model call, so it is known at stream START. */
  actingUserId?: string;
}

/** TASK-930 §2.3 — ONE extracted span, in the agent's output vocabulary rather than `apps/nlp`'s. */
export interface AgentNerEntity {
  text: string;
  label: string;
  start: number;
  end: number;
  score?: number;
  /** TASK-1114 OD-12 — the ConText/NegEx polarity apps/nlp assigned; absent when it sent none. */
  assertion?: AgentNerAssertion | null;
  /** TASK-1114 OD-12 — apps/nlp's normalized surface form. */
  normalizedText?: string | null;
  /** TASK-1114 OD-12 — the ontology codes the entity linker resolved; only the non-null ones. */
  codes?: AgentNerCodes;
}

/** TASK-1114 OD-12 — apps/nlp `AssertionStatus`, the closed vocabulary. */
export const AGENT_NER_ASSERTIONS = ['PRESENT', 'ABSENT', 'HISTORICAL', 'FAMILY', 'HYPOTHETICAL'] as const;
export type AgentNerAssertion = (typeof AGENT_NER_ASSERTIONS)[number];

export interface AgentNerCodes {
  snomed?: string;
  icd?: string;
  rxnorm?: string;
  loinc?: string;
  umls?: string;
}

/** TASK-1114 OD-12 — one deterministically extracted vital sign. */
export interface AgentNerVital {
  name: string;
  value: number;
  unit?: string;
}

export interface AgentNerInvocationResult {
  entities: AgentNerEntity[];
  /** The model id actually sent on the wire — what the usage row attributes the call to. */
  model: string | null;
  /** Characters SENT, the unit `ner.extract` meters on. Counted here so the caller cannot disagree with the wire. */
  charCount: number;
  /**
   * TASK-959 §3.2 — wall-clock milliseconds `apps/nlp` spent in the model for THIS call
   * (`inference_ms`, on every inference response since the P-NLP lane). `null` when the service
   * reported none: a compute row nobody measured is worse than no compute row.
   */
  inferenceMs: number | null;
  /**
   * TASK-1099 — the gateway's own wall clock around the nlp hop: the TASK-999 fallback for a call
   * apps/nlp reported no positive `inference_ms` for (a warm model answers in under a millisecond).
   */
  totalMs: number;
  /**
   * TASK-959 §3.1 — the device the checkpoint was resolved onto (`cuda` / `mps` / `cpu`), which
   * DECIDES the unit (`GPU_SECOND` vs `CPU_SECOND`) rather than describing it. `null` for an
   * absent value AND for a spelling outside the closed vocabulary — a near-miss like `gpu` must
   * not be coerced into the expensive unit.
   */
  device: ComputeDevice | null;
  /** TASK-1114 OD-12 — apps/nlp's `vitals`, as name / value / unit; `null` when it found none. */
  vitals: AgentNerVital[] | null;
  /**
   * TASK-1123 OD-3 — whether apps/nlp ran its assertion pass over a configured lexicon. `false`
   * (a row with no taxonomy) means no entity carries `assertion`: "not checked" is not "present".
   */
  assertionComputed: boolean;
  /** TASK-1123 — spans the row's label validators removed from `entities`, kept visible. */
  rejectedEntities: AgentNerEntity[];
  /** TASK-1114 OD-12 — apps/nlp's `model_version`; `null` when it reported none. */
  modelVersion: string | null;
}

/**
 * TASK-1114 OD-12 — the run metrics of ONE NER call: the gateway's wall clock as `latencyMs`, and
 * the NLP facts (inference time, device, characters, model version). Tokens and cost do not apply
 * to token classification, so they are `null` — "not a token-metered run", never zero.
 */
export function nerRunMetrics(result: AgentNerInvocationResult, provider: string | null): RunMetricsResponse {
  return {
    latencyMs: result.totalMs,
    ttftMs: null,
    inputTokens: null,
    outputTokens: null,
    costEstimate: null,
    provider,
    model: result.model,
    inferenceMs: result.inferenceMs,
    device: result.device,
    charCount: result.charCount,
    modelVersion: result.modelVersion,
  };
}

/** The TTS forward body the gateway's speech proxy already speaks (`SpeechSynthesizeRequest`). */
export interface AgentSpeechRequest {
  input: string;
  voice: string;
  response_format?: 'pcm' | 'wav' | 'mp3';
  speed?: number;
  model?: string;
  language?: string;
  ssml?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * TASK-957 F-2/F-3 — a usage block TEXT sent, or `null`.
 *
 * Unlike {@link asRecord} this does NOT degrade a missing block to `{}`: an empty object would
 * reach `parseTextUsageDetail` as a block with no `endpoint_kind`, which it rejects anyway — but
 * the caller's "did TEXT report usage at all" test must stay a question about presence, not a
 * question about emptiness.
 */
function usageBlock(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** TASK-959 — a positive integer millisecond reading, or `null`. Zero is "nothing to record". */
function positiveMs(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

/**
 * TASK-959 §3.1 — a device from the CLOSED vocabulary, or `null`.
 *
 * The value decides a UNIT (`cuda`/`mps` → `GPU_SECOND`, `cpu` → `CPU_SECOND`), and the two are
 * priced an order of magnitude apart, so a near-miss spelling is refused here rather than at
 * emit time — by then the unit has already been chosen.
 */
function computeDevice(value: unknown): ComputeDevice | null {
  return typeof value === 'string' && (COMPUTE_DEVICES as readonly string[]).includes(value) ? (value as ComputeDevice) : null;
}

/**
 * Executes a RESOLVED agent (TASK-863 §3.5). TEXT_GENERATION goes through the existing
 * `apps/text` `/api/v1/generate` call path with the same enrichment every sanctioned caller
 * applies (`applyTextRuntimeProfile` then `applyTenantProviderOverrides` — never a new HTTP
 * client, never a credential of its own). TTS and batch ASR are PREPARED here and executed by
 * the gateway's existing speech proxy / transcription-job path.
 */
/**
 * TASK-1036 OD-8 — a TEXT_GENERATION agent published BEFORE `message` existed froze the old
 * default `inputSchema` (`{ text, variables }`, closed), so a caller sending the new name would be
 * refused by a schema that predates it. For such a schema ONLY — it names `text` and does not name
 * `message` — a body carrying `message` (and no `text`) is validated as the `text` body it is
 * equivalent to. An agent whose own schema declares `message` is validated verbatim: its author
 * meant that field. The runtime reads either spelling through `readTextAgentMessage`.
 */
function legacyMessageAlias(resolved: ResolvedAgent, input: unknown): unknown {
  if (resolved.task !== 'TEXT_GENERATION') return input;
  const schema = resolved.compiledConfig.inputSchema as { properties?: Record<string, unknown> } | null | undefined;
  const properties = schema?.properties;
  if (!properties || !('text' in properties) || 'message' in properties) return input;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return input;
  const { message, ...rest } = input as Record<string, unknown>;
  if (message === undefined || rest.text !== undefined) return input;
  return { ...rest, text: message };
}

/** Per-call options for `invokeText` / `invokeNer` (TASK-1038 E2 fix 4, R2). */
export interface AgentInvocationCallOptions {
  /** Aborts the upstream TEXT / NLP request (an agent run's cancel or ceiling). */
  signal?: AbortSignal;
  /**
   * TASK-1050 — the guardrail ATTRIBUTION the calling service knows from its OWN reads (never from a
   * client): the consultation, the context items behind each prompt region (the input block is the
   * `input` region), the items the output becomes, and the run correlation. Stated on the egress hints
   * (`region_items` / `response_items`) and as the trusted `X-Hope-*` headers. Absent ⇒ none is sent.
   */
  attribution?: AgentInvocationAttribution;
  /**
   * TASK-1181 — set ONLY by a caller whose invocation writes a NOTE (the comprehensive summary):
   * sent to TEXT as `output_language`, so its output-language guard enforces the note's language.
   * Absent ⇒ no field (the fact ledger, the playground and the public invoke route).
   */
  outputLanguage?: OutputLanguageRequestField;
}

/** TASK-1050 — see {@link AgentInvocationCallOptions.attribution}. */
export type AgentInvocationAttribution = Pick<TextEgressHints, 'consultationId' | 'regionItems' | 'responseItems' | 'correlation' | 'responseUse'>;

/** A stream attempt whose first frame was a provider failure. Never leaves this service as is. */
interface FailedStreamAttempt {
  failedBeforeFirstFrame: true;
  stream: Readable;
}

type TextAttemptOutcome = { served: AgentTextInvocationResult | AgentTextStreamInvocation } | { failedStream: Readable } | { error: unknown };

/**
 * A chain candidate as the agent the composer reads. A task default keeps this agent's own prompt
 * and schema (the candidate carries them unchanged); a fallback agent brings its own.
 */
function agentOfCandidate(resolved: ResolvedAgent, candidate: ResolvedTextCandidate): ResolvedAgent {
  const compiled = resolved.compiledConfig;
  return {
    ...resolved,
    slug: candidate.agent.slug,
    agentVersionId: candidate.agent.versionId,
    versionNumber: candidate.agent.versionNumber,
    tenantId: candidate.agent.tenantId,
    source: candidate.agent.source,
    providerOverride: candidate.providerOverride,
    compiledConfig: {
      ...compiled,
      model: { ...compiled.model, slug: candidate.modelSlug, provider: candidate.provider },
      instruction: candidate.instruction as typeof compiled.instruction,
      resolvedPrompt: candidate.resolvedPrompt,
      parameters: candidate.parameters,
      tools: candidate.tools,
      // A fallback that serves under another agent is held to that agent's contract; one that
      // declares none widens to the primary's.
      outputSchema: candidate.outputSchema ?? compiled.outputSchema,
    },
    models: [
      {
        ...(primaryModelOf(resolved) as ResolvedAgentModel),
        role: 'primary',
        slug: candidate.modelSlug,
        provider: candidate.provider,
        wireModelId: candidate.model,
        ...(candidate.deploymentKind ? { deploymentKind: candidate.deploymentKind } : { deploymentKind: undefined }),
      },
    ],
  };
}

/** A safety stop in a frame is a verdict on the content: no other model gets to answer it. */
const SAFETY_FRAME_CODE = /^(GUARDRAIL_|CONTENT_|EGRESS_)/;

/** `true` the first frame is a provider failure, `false` it is anything else, `null` none yet. */
function firstFrameVerdict(text: string): boolean | null {
  for (const raw of text.replace(/\r\n/g, '\n').split('\n\n').slice(0, -1)) {
    const lines = raw.split('\n').filter((line) => !line.startsWith(':'));
    if (lines.length === 0) continue; // an SSE ping is not a frame
    if (!lines.some((line) => line.trim() === 'event: error' || line.trim() === 'event:error')) return false;
    try {
      const data = lines.find((line) => line.startsWith('data:'))?.slice(5) ?? '{}';
      const payload = JSON.parse(data) as { code?: unknown; error_code?: unknown };
      return !SAFETY_FRAME_CODE.test(String(payload.code ?? payload.error_code ?? ''));
    } catch {
      return true;
    }
  }
  return null;
}

/**
 * Reads `upstream` up to its first real frame, at most `boundMs`, and hands back a stream that
 * replays what was read and carries the rest.
 */
function readFirstFrame(upstream: Readable, boundMs: number): Promise<{ stream: Readable; failed: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let ended = false;
    let settled = false;
    const settle = (failed: boolean, streamError?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      upstream.off('readable', onReadable);
      upstream.off('end', onEnd);
      upstream.off('error', onError);
      const out = new PassThrough();
      if (chunks.length > 0) out.write(Buffer.concat(chunks));
      if (streamError) out.destroy(streamError);
      else if (ended) out.end();
      else {
        upstream.on('error', (error) => out.destroy(error));
        out.on('close', () => upstream.destroy());
        upstream.pipe(out);
      }
      resolve({ stream: out, failed });
    };
    const onReadable = (): void => {
      let chunk: unknown = upstream.read();
      while (chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const verdict = firstFrameVerdict(Buffer.concat(chunks).toString('utf8'));
        if (verdict !== null) {
          settle(verdict);
          return;
        }
        chunk = upstream.read();
      }
    };
    const onEnd = (): void => {
      ended = true;
      settle(false);
    };
    const onError = (error: Error): void => settle(false, error);
    const timer = setTimeout(() => settle(false), boundMs);
    timer.unref?.();
    upstream.on('readable', onReadable);
    upstream.on('end', onEnd);
    upstream.on('error', onError);
  });
}

@Injectable()
export class AgentInvocationService {
  private readonly logger = new Logger(AgentInvocationService.name);
  private readonly textServiceUrl: string;
  private readonly nlpServiceUrl: string;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    private readonly textRequestEnrichment: TextRequestEnrichmentService,
    @Optional() private readonly secretsService?: SecretsService,
    // TASK-950 (D-5) — this service is the ONLY place the agent plane can see WHO is calling,
    // and it needs to: a machine caller resolves the schema's user-identity field and a human
    // one must not. `@Optional()` and TRAILING because the class does not extend `BaseService`
    // (it broadcasts nothing and tracks no entity) and every existing unit test constructs it
    // with three positional arguments; a required parameter here would break them, and a
    // base-class change would give every invocation an audit row nobody asked for. Absent CLS
    // means no service account is observable, so the identity path is simply not taken —
    // exactly the answer a human caller already gets.
    @Optional() private readonly clsService?: ClsService<IActiveUserContext>,
    // The find-or-provision resolver (TASK-950 L1), wired by `AgentServiceModule`. `@Optional()`
    // for the same construction reason, but NEVER silently skipped: a call that HAS a frozen
    // binding, a machine caller and a supplied value and finds no resolver raises 503. Silence
    // there would drop the clinician on the floor and leave nothing behind saying so.
    @Optional() @Inject(IContextUserIdentityService) private readonly userIdentity?: IContextUserIdentityService,
    // TASK-1059 C-0 — the runtime medical judge over the caller's NARRATIVE input, before it is
    // combined with the prompt. Optional + trailing for the positional fixtures; unwired ⇒ nothing
    // is judged here.
    @Optional() @Inject(IContextMedicalJudgeService) private readonly contextJudge?: IContextMedicalJudgeService,
    // The pre-summary guard's words (`consultation.note.clinicalGuards`). Optional + trailing for the
    // positional fixtures; unwired ⇒ no drug is read as stopped, and the text is kept as written.
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
    // TASK-1150 AC-20 — the chain a failed primary walks. Optional + trailing for the positional
    // fixtures; unwired, a direct invocation runs its primary and stops, as it did.
    @Optional() private readonly textAgents?: TextAgentResolverService,
  ) {
    // Bootstrap TRANSPORT address (rule 00): the only sanctioned env default.
    this.textServiceUrl = this.configService.get<string>('TEXT_URL') ?? 'http://localhost:8862';
    this.nlpServiceUrl = this.configService.get<string>('NLP_URL') ?? 'http://localhost:8864';
  }

  /** TIER 3 — the invocation body against the agent's declared `inputSchema`. */
  inputProblems(resolved: ResolvedAgent, input: unknown): string[] {
    return jsonSchemaValueProblems(resolved.compiledConfig.inputSchema, legacyMessageAlias(resolved, input));
  }

  /**
   * TIER 3 (TASK-890 §3.4) — the request's `context` object against the agent's BOUND context
   * schema, as FROZEN into `compiledConfig.contextSchema.payloadSchema` at publish time.
   *
   * Frozen, not resolved: the runtime never reads a schema row (invariant 4), so a tenant that
   * edits its schema after publishing does not silently change what a published agent accepts.
   * An agent that binds no schema declares no `context` vocabulary, so there is nothing to
   * check and nothing to refuse — `[]`, not "everything is invalid".
   */
  contextProblems(resolved: ResolvedAgent, context: unknown): string[] {
    const payloadSchema = boundContextPayloadSchema(resolved);
    if (payloadSchema === null) return [];
    // J3-5 — a schema declaring ONE kind keyed `context` has no envelope worth carrying, so the
    // agent path validates the kind's own schema against the flat payload (either shape reaches
    // the same object). Every other schema is checked against the envelope, verbatim.
    const soleKind = soleContextKindSchema(payloadSchema);
    if (soleKind === null) return jsonSchemaValueProblems(payloadSchema, context ?? {});
    return jsonSchemaValueProblems(soleKind, unwrapSingleKindContextPayload(payloadSchema, context ?? {}) ?? {});
  }

  /**
   * The object `{{context.*}}` resolves against for THIS agent (J3-5).
   *
   * Under the single-kind rule both call shapes converge: an invocation caller sends the flat
   * kind object and a workflow trigger arrives as the envelope, and one unwrap answers both — so
   * the same prompt renders identically here, on the draft bench, and on the durable lane's
   * `_prompt_scope` mirror.
   */
  private contextScopeFor(resolved: ResolvedAgent, context: unknown): Record<string, unknown> | undefined {
    const payloadSchema = boundContextPayloadSchema(resolved);
    const resolvedContext = payloadSchema === null ? context : unwrapSingleKindContextPayload(payloadSchema, context);
    return resolvedContext !== null && typeof resolvedContext === 'object' && !Array.isArray(resolvedContext)
      ? (resolvedContext as Record<string, unknown>)
      : undefined;
  }

  /**
   * `options.signal` (TASK-1038 E2 fix 4, R2) aborts the upstream request — an agent RUN's cancel
   * and its ceiling. Absent, the request is unchanged.
   */
  async invokeText(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    mode: 'blocking',
    options?: AgentInvocationCallOptions,
  ): Promise<AgentTextInvocationResult>;
  async invokeText(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    mode: 'stream',
    options?: AgentInvocationCallOptions,
  ): Promise<AgentTextStreamInvocation>;
  async invokeText(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    mode: 'blocking' | 'stream',
    options?: AgentInvocationCallOptions,
  ): Promise<AgentTextInvocationResult | AgentTextStreamInvocation> {
    // TASK-1180 TS-15 — every line written while this invocation runs names the agent.
    return withLogContext({ agentSlug: resolved.slug }, () => this.invokeTextBound(resolved, tenantId, input, mode, options));
  }

  private async invokeTextBound(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    mode: 'blocking' | 'stream',
    options?: AgentInvocationCallOptions,
  ): Promise<AgentTextInvocationResult | AgentTextStreamInvocation> {
    if (resolved.task !== 'TEXT_GENERATION') {
      throw new BadRequestException(`Agent '${resolved.slug}' is a ${resolved.task} agent; invocations apply to TEXT_GENERATION agents only.`);
    }
    // TIER 3 (§3.4) — enforced HERE rather than only at the controller, so every caller of this
    // service (the route, the draft test, a future job) gets the same refusal for the same
    // reason. A context the agent's frozen schema does not admit never reaches a model.
    const contextProblems = this.contextProblems(resolved, input.context ?? {});
    if (contextProblems.length > 0) {
      // The SAME named refusal the draft bench raises (`AgentService.assertContextConforms`), so a
      // caller that fixed a violation on the bench recognises it if it recurs in production.
      throw new BadRequestException({
        message: `The supplied context does not satisfy the schema agent '${resolved.slug}' binds (version ${
          resolved.compiledConfig.contextSchema?.versionNumber ?? 'unknown'
        }).`,
        code: 'CONTEXT_SCHEMA_VIOLATION',
        findings: contextProblems,
      });
    }

    // TASK-950 (D-3/D-5/D-6) — the schema's USER-IDENTITY field, resolved to a tenant user.
    //
    // AFTER the context gate on purpose: a context the agent's frozen schema does not admit is a
    // 400, and a refused request must never provision a user as a side effect. BEFORE the model
    // call for the mirror-image reason — the acting clinician is decided, and any refusal about
    // them raised, while nothing has been spent.
    //
    // Covers BOTH modes: `blocking` and `stream` reach the model through this one method, so
    // there is one insertion here and no second gate to keep in step.
    //
    // TASK-950 (decision 3, fast win) — the answer is now RETURNED as well as logged, so the
    // gateway can stamp it on this call's usage row (`AiUsageEvent.doctorId`). Captured here, at
    // the single resolution point, and carried to both returns below: the stream return happens
    // after the model call, and re-resolving there could provision a second time.
    // TASK-1059 C-0 / OD-5 — the caller's narrative input is judged BEFORE it is combined with the
    // prompt (and before any user is provisioned for a request that may yet be refused).
    input = await this.judgeCallerInput(resolved, tenantId, input, options?.attribution?.consultationId ?? undefined);

    const actingUserId = await this.resolveContextUserIdentity(resolved, tenantId, input);
    const actingUser: { actingUserId?: string } = actingUserId ? { actingUserId } : {};

    return this.walkTextChain(resolved, tenantId, input, mode, options, actingUser);
  }

  /**
   * TASK-1150 AC-20 — the primary, then the resolved chain. The chain is resolved only after a
   * failure, so a call that works costs no extra read. Everything before this point (the context
   * gate, the judge, the acting user) ran once and is not repeated per candidate.
   */
  private async walkTextChain(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    mode: 'blocking' | 'stream',
    options: AgentInvocationCallOptions | undefined,
    actingUser: { actingUserId?: string },
  ): Promise<AgentTextInvocationResult | AgentTextStreamInvocation> {
    const startedAt = Date.now();
    const attempt = async (agent: ResolvedAgent, kind?: string): Promise<TextAttemptOutcome> => {
      try {
        const result = await this.invokeTextOn(agent, tenantId, input, mode, options, actingUser, kind);
        return 'failedBeforeFirstFrame' in result ? { failedStream: result.stream } : { served: result };
      } catch (error) {
        if (!this.mayWalkPast(error, options)) throw error;
        return { error };
      }
    };

    // TASK-1188 Phase 0 finding 7 — the primary passes the tenant model gate (plan, switch-offs,
    // suspended connections) BEFORE it is called, exactly as `resolveFromAgent` admits it for the
    // chain. autoSwitch off: the refusal (409) propagates from here. On: the primary is skipped.
    // TASK-1188 Phase 2 follow-up — no text resolver means no gate: fail closed, never call the primary unchecked.
    if (!this.textAgents) throw new EligibilityGateUnavailableException('AgentInvocationService: no text resolver opens the model gate');
    const admission = await this.textAgents.admitPrimary(resolved, tenantId);
    // The primary's failure, or `null` when the gate refused it and it was never called.
    let first: Exclude<TextAttemptOutcome, { served: unknown }> | null = null;
    if (admission.available) {
      const outcome = await attempt(resolved);
      if ('served' in outcome) return outcome.served;
      first = outcome;
    }

    const walk = await this.textChainFor(resolved, tenantId);
    let budgetSpent = false;
    let lastError: unknown;
    for (const candidate of walk.chain) {
      if (!chainBudgetAllows(walk.budget, startedAt)) {
        this.logger.warn({
          message: 'Agent invocation chain stopped: the time limit for starting attempts is spent',
          code: INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE,
          agentSlug: resolved.slug,
          nextKind: candidate.kind,
        });
        budgetSpent = true;
        break;
      }
      const next = await attempt(agentOfCandidate(resolved, candidate), candidate.kind);
      if ('served' in next) {
        this.logger.warn({
          message: 'Agent invocation served by a fallback candidate',
          agentSlug: resolved.slug,
          kind: candidate.kind,
          provider: candidate.provider,
        });
        return next.served;
      }
      if ('failedStream' in next) next.failedStream.destroy();
      else if ('error' in next) lastError = next.error;
    }
    // TASK-1168 AC-4 — every candidate lost, and the platform default was not among them because the
    // tenant's switch left it out: the caller is told that, not the primary's generic failure.
    if (walk.platformDefaultsOff && !budgetSpent) {
      this.logger.warn({
        message: 'Agent invocation chain exhausted with the platform default left out',
        code: PLATFORM_DEFAULTS_OFF,
        reason: PLATFORM_DEFAULTS_OFF_REASON,
        tenantId,
        taskKey: 'text.generation',
        agentSlug: resolved.slug,
      });
      if (first && 'failedStream' in first) first.failedStream.destroy();
      throw new PlatformDefaultsOffException('text.generation', resolved.slug, first ? ('error' in first ? first.error : undefined) : lastError);
    }
    // A refused primary was never called: the caller hears the last candidate's failure, or — with
    // no candidate left — the refusal itself.
    if (!first) {
      if (lastError !== undefined) throw lastError;
      if (admission.available) throw new Error('unreachable: an admitted primary always has an outcome');
      throw new ModelUnavailableException(admission.reason, primaryModelOf(resolved)?.slug ?? resolved.compiledConfig.model.slug, tenantId);
    }
    // Every candidate lost. The caller hears about the call it made: the primary's own failure.
    if ('failedStream' in first) return { stream: first.failedStream, ...actingUser };
    throw first.error;
  }

  /** Only an answer FROM TEXT is a reason to try another model; a safety stop never is. */
  private mayWalkPast(error: unknown, options: AgentInvocationCallOptions | undefined): boolean {
    if (!this.textAgents || options?.signal?.aborted || error instanceof HttpException) return false;
    if (textGuardrailStop(error)) return false;
    return typeof (error as { response?: { status?: unknown } } | null)?.response?.status === 'number';
  }

  /** Fail-open: a chain that will not resolve leaves the primary's failure as the answer. */
  private async textChainFor(
    resolved: ResolvedAgent,
    tenantId: string,
  ): Promise<{ chain: ResolvedTextCandidate[]; budget?: InferenceRetryLane; platformDefaultsOff?: true }> {
    try {
      const spec = await this.textAgents!.resolveFromAgent(resolved, tenantId);
      if (!spec.fallback.autoSwitch) return { chain: [] };
      return {
        chain: spec.fallback.chain,
        ...(spec.fallback.retry ? { budget: spec.fallback.retry.batch } : {}),
        ...(spec.fallback.platformDefaultsOff ? { platformDefaultsOff: true as const } : {}),
      };
    } catch (error) {
      // TASK-1168 — no candidate was left because the switch left the platform default out.
      if (error instanceof PlatformDefaultsOffException) return { chain: [], platformDefaultsOff: true };
      this.logger.warn({
        message: 'Agent invocation chain did not resolve; the primary failure stands',
        agentSlug: resolved.slug,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return { chain: [] };
    }
  }

  /** One candidate: compose, enrich, post. `kind` is absent on the primary. */
  private async invokeTextOn(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    mode: 'blocking' | 'stream',
    options: AgentInvocationCallOptions | undefined,
    actingUser: { actingUserId?: string },
    candidateKind?: string,
  ): Promise<AgentTextInvocationResult | AgentTextStreamInvocation | FailedStreamAttempt> {
    const compiled = resolved.compiledConfig;
    const parameters = asRecord(compiled.parameters);
    const generation = asRecord(parameters.generation);
    const boundVariables = asRecord(asRecord(compiled.instruction).variables);
    const variables = { ...boundVariables, ...asRecord(input.variables) };
    // TASK-890 §3.3 — the SAME scope the workflow lanes build: `input.*` (this body), `context.*`
    // (the request's context object, already validated against the agent's frozen schema by the
    // controller through `contextProblems`) and the bare bound names, caller's winning.
    // Scope construction is inside the same failure mapping as the render: a `{ path }` binding
    // is resolved through the same grammar, so an unresolvable binding is the caller's 400
    // naming the path, not a 500.
    // TASK-947 — the render goes through `composePrompt`, which is the ONE entry point for all
    // three instruction forms: the two single-body shapes pass straight through it (`selected:
    // []`), and a composite selects its fragments over THIS scope — the same object the
    // templates render against, so what a condition saw and what the prompt saw cannot differ.
    const trigger = this.contextScopeFor(resolved, input.context);
    // The ONE composer (`composeMessages`): platform rules, then the agent's composed instruction
    // in the SYSTEM message; the caller's text in the USER message as a delimited data block, so
    // nothing a caller sends can read as an instruction.
    const composed = this.renderScoped(resolved.slug, () => {
      // TASK-983 R9 — EVERY missing variable, in ONE refusal, BEFORE the render.
      //
      // Both halves, because the seeded agents use both: a placeholder the template reads
      // directly, and an `instruction.variables` `{ path }` BINDING, which the scope builder
      // resolves eagerly and which therefore used to throw before any template was looked at
      // (the live 2026-09-17 finding on `general-medicine-summarization`, whose nine context
      // paths are ALL bindings read under bare names).
      const scope = this.assertPromptVariablesSupplied(resolved.slug, compiled.resolvedPrompt, {
        variables,
        input,
        trigger,
        templateRef: `agent:${resolved.slug}`,
        // TASK-1036 OD-10 — the frozen template declarations: an absent OPTIONAL variable renders
        // `""` (or its default); a required one still fails by name.
        variableDeclarations: resolvedPromptVariableDeclarations(compiled.resolvedPrompt),
      });
      return composeMessages({
        platformRules: platformRules(),
        resolvedPrompt: compiled.resolvedPrompt,
        scope,
        // TASK-1036 OD-8 — `message`, else the deprecated `text` alias; neither (a `{ variables }`
        // body) emits an empty block, so the user message is `''`.
        dataBlocks: [agentInputBlock(readTextAgentMessage(input))],
        templateRef: `agent:${resolved.slug}`,
        // TASK-1036 OD-10 — a whitespace-only block is dropped, not sent as an empty section.
        dropEmptyBlocks: true,
      });
    });
    const systemPrompt = composed.system;
    const promptFragments = compiled.resolvedPrompt?.source === 'composite' ? { selected: [...composed.selected] } : null;
    // TASK-947 R2 M-1 — an exclusion left NO server-side record on this lane, so a safety fragment
    // dropped by a wrong-typed caller input was unreconstructible. Keys and reasons only (never the
    // evaluator's detail, which can echo a scope value): a `condition_error` is always an authoring
    // or contract defect and gets WARN; a `condition_false` is ordinary traffic and gets DEBUG.
    if (composed.excluded.length > 0) {
      const entry = {
        message: 'Composite instruction: fragments excluded for this call',
        agentSlug: resolved.slug,
        agentVersionId: resolved.agentVersionId,
        excluded: composed.excluded.map(({ key, reason }) => ({ key, reason })),
      };
      if (composed.excluded.some((exclusion) => exclusion.reason === 'condition_error')) this.logger.warn(entry);
      else this.logger.debug(entry);
    }

    // TASK-890 F9 — what goes on the wire is the ROUTED id (`AiModel.wireModelId`), never the
    // catalogue slug. Resolved BEFORE the body is built so an unroutable row is a named refusal
    // here rather than a 502 relayed from an engine that was handed a name it does not know.
    const wireModel = this.requireWireModelId(resolved);

    const body: Record<string, unknown> = {
      prompt: composed.user,
      ...(systemPrompt ? { system_prompt: systemPrompt } : {}),
      ...(compiled.model.provider ? { provider: compiled.model.provider } : {}),
      model: wireModel,
      ...(typeof generation.temperature === 'number' ? { temperature: generation.temperature } : {}),
      ...(typeof generation.maxTokens === 'number' ? { max_tokens: generation.maxTokens } : {}),
      ...(typeof generation.topP === 'number' ? { top_p: generation.topP } : {}),
      // TASK-1001 OD-10 — decode-time repetition pressure, exactly like `top_p`: sent only when the
      // agent authored it, so an absent key lets TEXT apply the platform default instead.
      ...(typeof generation.frequencyPenalty === 'number' ? { frequency_penalty: generation.frequencyPenalty } : {}),
      ...(typeof generation.presencePenalty === 'number' ? { presence_penalty: generation.presencePenalty } : {}),
      // TASK-930 §5 — the author's explicit `responseFormat` first; failing that, the agent's own
      // DECLARED `outputSchema` as a `json_schema` constraint. Without the second half the column
      // was documentation: an agent could promise `{ case_note, redactions }` and be handed prose.
      ...agentResponseFormat(resolved.slug, compiled.outputSchema, parameters),
      stream: mode === 'stream',
      context: { agentSlug: resolved.slug, agentVersionId: resolved.agentVersionId },
      // TASK-1181 — only a note-writing caller asks for the output-language guard.
      ...(options?.outputLanguage ? { output_language: options.outputLanguage } : {}),
    };
    // The same enrichment order every sanctioned `/api/v1/generate` caller uses: hyper-parameter
    // profile first, then the tenant → SYSTEM credential fold (`provider_overrides`, funding).
    // TASK-891 — `generation` is passed because the agent's REASONING posture (OD-4) is the one
    // hyper-parameter with no first-class field on `GenerateRequest`: it travels on the `extra`
    // ride-along, which is what this call builds. Without it an agent whose author turned
    // reasoning off still reasoned here — on the very surface a tenant admin uses to check the
    // control they just set.
    await this.textRequestEnrichment.applyTextRuntimeProfile(body as { provider?: string; model?: string }, generation);
    // TASK-958 D-3/D-4 — the RESOLVED agent's own credential is authoritative for this
    // call. The agent's primary model may be declared on a NON-default connection, and
    // `applyTenantProviderOverrides` folds by PROVIDER NAME (the tenant's default row),
    // so without this an agent bound to the second OpenAI account would be forwarded
    // on the first one's key and metered against it. The enrichment returns early when
    // `provider_overrides` is already present, which is exactly the contract it states.
    const resolvedOverride = resolved.providerOverride;
    if (resolvedOverride) {
      const { provider: overrideProvider, ...entry } = resolvedOverride;
      (body as { provider_overrides?: Record<string, unknown> }).provider_overrides = { [overrideProvider]: entry };
    }
    // The primary row's `deploymentKind` decides the egress locality stamped on the body.
    const attribution = options?.attribution ?? {};
    await this.textRequestEnrichment.applyTenantProviderOverrides(body as { provider?: string }, {
      deploymentKind: resolved.models.find((entry) => entry.role === 'primary')?.deploymentKind ?? null,
      phase: 'invoke',
      agentSlug: resolved.slug,
      candidateKind: candidateKind ?? null,
      // TASK-1050 — the caller's attribution; the consultation also feeds `known_phi`.
      ...attribution,
      // TASK-1047 FC-4 — the composer's governance of `system_prompt`; the enrichment sends
      // `system_governance` only when the registry vouches for every piece (FC-3).
      systemGovernance: { governance: composed.governance ?? null, platformPieces: platformPiecesOf({ platformRules: platformRules() }), tenantId },
    });
    const correlation = guardrailCorrelationHeaders({ ...(attribution.correlation ?? {}), consultationId: attribution.consultationId ?? null });
    const headers = internalServiceHeaders({
      serviceToken: await resolveInternalAccessToken(this.secretsService, 'INTERNAL_ACCESS_TOKEN'),
      tenantId,
      tenantlessReason: TENANTLESS.CONTROL_PLANE,
      ...(Object.keys(correlation).length > 0 ? { extra: correlation } : {}),
    });

    if (mode === 'stream') {
      const response = await this.httpService.axiosRef.post(`${this.textServiceUrl}/api/v1/generate`, body, {
        headers: { ...headers, Accept: 'text/event-stream' },
        responseType: 'stream',
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      // TASK-1079 r17 (D16) — the pre-summary recorded-allergy guard covers the stream too (the text is
      // held and released guarded; every other frame passes through unchanged).
      // TASK-1150 — TEXT answers 200 before the provider has said anything, so a provider failure
      // arrives as the first frame. Read that far, so the walk can still move on.
      const peeked = await this.peekFirstFrame(response.data as Readable, tenantId);
      if (peeked.failed) return { failedBeforeFirstFrame: true, stream: peeked.stream };
      const upstream = peeked.stream;
      return {
        ...(candidateKind ? { candidateKind } : {}),
        stream: isPreSummaryAgent(resolved.slug, resolved.capabilities)
          ? guardPreSummaryStream(upstream, preSummaryRecordsFromInput(input), {
              warnings: true,
              vocabulary: (await resolveClinicalGuards(this.effectiveSettings, tenantId, this.logger))?.medication,
            })
          : upstream,
        ...actingUser,
      };
    }

    const response = await this.httpService.axiosRef.post(`${this.textServiceUrl}/api/v1/generate`, body, {
      headers,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    const data = (response.data ?? {}) as {
      content?: string;
      summary?: string;
      provider?: string;
      model?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      usage_detail?: unknown;
      guardrail_usage?: unknown;
    };
    const text = data.content ?? data.summary ?? '';
    return {
      ...(candidateKind ? { candidateKind } : {}),
      // TASK-1079 r15 (lane K2) — SAFETY: a pre-summary agent's output never says "no known
      // allergies" over a prior record this invocation was given that states one, and a recorded
      // allergy it never names is added. The records are the (judged) input the model saw.
      // TASK-1122 — and a drug those records stopped is marked with its stop date.
      text: isPreSummaryAgent(resolved.slug, resolved.capabilities)
        ? guardAgentPreSummary(
            text,
            preSummaryRecordsFromInput(input),
            (await resolveClinicalGuards(this.effectiveSettings, tenantId, this.logger))?.medication,
          )
        : text,
      provider: data.provider ?? compiled.model.provider ?? null,
      model: data.model ?? wireModel,
      usage: data.usage ? { promptTokens: data.usage.prompt_tokens ?? null, completionTokens: data.usage.completion_tokens ?? null } : null,
      // TASK-957 F-2 / F-3 — carried, not interpreted. See the field docs on
      // `AgentTextInvocationResult`.
      usageDetail: usageBlock(data.usage_detail),
      guardrailUsage: usageBlock(data.guardrail_usage),
      promptFragments,
      guardrailNotices: textGenerationNotices(response.data),
      outputLanguageStatus: textOutputLanguageStatus(response.data),
      ...actingUser,
    };
  }

  /**
   * Hold the stream until its first real frame says whether the provider failed, for at most the
   * live time limit: a slower first frame passes straight through, so a client is never held longer
   * than that. No walker wired, or no readable limit, means no hold, exactly as before.
   */
  private async peekFirstFrame(upstream: Readable, tenantId: string): Promise<{ stream: Readable; failed: boolean }> {
    if (!this.textAgents || typeof upstream?.read !== 'function') return { stream: upstream, failed: false };
    const retry = await readInferenceRetryPolicy(this.effectiveSettings, tenantId, this.logger);
    if (!retry) return { stream: upstream, failed: false };
    return readFirstFrame(upstream, retry.live.totalBudgetMs);
  }

  /**
   * TASK-930 §2.4 — run a `NAMED_ENTITY_RECOGNITION` agent against `apps/nlp`.
   *
   * ## Why this is not `invokeText` with a different URL
   *
   * Token classification is a ONE-SHOT pass over the whole document: there is no prompt to
   * assemble, no session to stream and no provider credential to fold in. `apps/nlp` serves it
   * from platform-hosted weights, which is exactly why `AGENT_TASK_SERVICE.NAMED_ENTITY_RECOGNITION`
   * is `null` — there is no `AiProviderConnection` plane to consult, so none is consulted here.
   *
   * ## What goes on the wire
   *
   * The route's `model_name` is REQUIRED (an absent one is a 503 at `apps/nlp`, by design), so it
   * is resolved from the agent's own materialised primary row rather than guessed: the declared
   * `wireModelId` when the row has one, and the catalogue LOCATOR (`sourceUri`) otherwise —
   * which is the normal case for the `built-in` NER catalogue, whose rows route by HF id and
   * legitimately declare no wire id (the publish gate exempts `platform-self-host` for exactly
   * this reason). `model_path` rides along when the resolver derived one.
   *
   * `labels` is the agent's INSTRUCTION (what to look for; an open-taxonomy extractor refuses
   * without it and a closed-taxonomy checkpoint ignores it), while `threshold` / `aggregation`
   * are its PARAMETERS (how hard to look). Each is omitted when the agent declared none, so the
   * checkpoint's own declaration keeps applying rather than being overwritten by a literal
   * chosen here.
   *
   * `X-Tenant-Id` is mandatory on this hop (owner directive 2026-08-16): an invocation always
   * has a tenant, so there is no tenant-less branch to declare.
   */
  async invokeNer(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    options?: AgentInvocationCallOptions,
  ): Promise<AgentNerInvocationResult> {
    // TASK-1180 TS-15 — every line written while this invocation runs names the agent.
    return withLogContext({ agentSlug: resolved.slug }, () => this.invokeNerBound(resolved, tenantId, input, options));
  }

  private async invokeNerBound(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    options?: AgentInvocationCallOptions,
  ): Promise<AgentNerInvocationResult> {
    if (resolved.task !== 'NAMED_ENTITY_RECOGNITION') {
      throw new BadRequestException(
        `Agent '${resolved.slug}' is a ${resolved.task} agent; entity extraction applies to NAMED_ENTITY_RECOGNITION agents only.`,
      );
    }
    const text = typeof input.text === 'string' ? input.text : '';
    if (text.length === 0) throw new BadRequestException('Provide `text` to extract entities from.');

    const compiled = resolved.compiledConfig;
    const parameters = asRecord(compiled.parameters);
    const instruction = asRecord(compiled.instruction);
    const primary = resolved.models.find((model) => model.role === 'primary');
    // Refused HERE rather than relayed: `apps/nlp` answers 503 "model not available" for an
    // absent `model_name`, which names neither this agent nor the row it binds.
    const modelName = wireModelIdOf(resolved) ?? primary?.sourceUri ?? null;
    if (!modelName) {
      throw new ConflictException({
        message:
          `Agent '${resolved.slug}' binds model '${compiled.model.slug}', which resolves to no checkpoint id, ` +
          'so there is nothing to send as `model_name` for token classification.',
        code: 'AGENT_MODEL_WIRE_ID_MISSING',
      });
    }

    const labels = Array.isArray(instruction.labels)
      ? (instruction.labels as unknown[]).filter((label): label is string => typeof label === 'string')
      : [];
    // TASK-1123 — the selected row's taxonomy, unchanged. Without it apps/nlp skips the assertion,
    // linker and vitals passes, and every entity keeps the schema default PRESENT.
    const clinicalTaxonomy = readClinicalTaxonomy(primary?.metaData);
    const body: Record<string, unknown> = {
      text,
      model_name: modelName,
      ...(primary?.localPath ? { model_path: primary.localPath } : {}),
      ...(typeof input.language === 'string' ? { language: input.language } : {}),
      ...(labels.length > 0 ? { labels } : {}),
      ...(typeof parameters.threshold === 'number' ? { threshold: parameters.threshold } : {}),
      ...(typeof parameters.aggregation === 'string' ? { aggregation_strategy: parameters.aggregation } : {}),
      ...(clinicalTaxonomy ? { clinical_taxonomy: clinicalTaxonomy, apply_label_validators: true } : {}),
      // TASK-1179 — nlp's attempt row (AI Activity) names the agent this call runs for. Attribution only.
      agent_slug: resolved.slug,
    };

    const headers = internalServiceHeaders({
      serviceToken: await resolveInternalAccessToken(this.secretsService, 'NLP_SERVICE_TOKEN'),
      tenantId,
      tenantlessReason: TENANTLESS.CONTROL_PLANE,
    });

    const startedAt = Date.now();
    const response = await this.httpService.axiosRef.post(`${this.nlpServiceUrl}/api/v1/classify/tokens`, body, {
      headers,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    const totalMs = Date.now() - startedAt;
    const data = asRecord(response.data);
    const assertionComputed = data.assertion_computed === true;
    return {
      entities: mapNerEntities(data.entities, assertionComputed),
      assertionComputed,
      rejectedEntities: mapNerEntities(data.rejected_entities, assertionComputed),
      model: modelName,
      charCount: [...text].length,
      // TASK-959 §3.2 — what apps/nlp measured, or nothing. Both readers refuse to guess: an
      // unmeasured call records characters and no compute, which is the correctable direction.
      inferenceMs: positiveMs(data.inference_ms),
      totalMs,
      device: computeDevice(data.device),
      vitals: mapNerVitals(data.vitals),
      modelVersion: typeof data.model_version === 'string' && data.model_version.length > 0 ? data.model_version : null,
    };
  }

  /**
   * TASK-950 §C5 — resolve the schema-declared user identity for a MACHINE caller, or answer
   * `null` because there is nothing to resolve.
   *
   * Four ways this legitimately answers `null`, none of them an error:
   *   · a HUMAN caller (a JWT, or an API key bound to a human) — D-5: the caller already IS the
   *     clinician, so naming a different one would be an impersonation, not a mapping;
   *   · the agent's frozen schema declares no `userIdentity` marker;
   *   · the marker is declared but this request supplied no value (D-2: presence is governed by
   *     the schema's own `required` flags, never by the marker);
   *   · the supplied value is not a string — the payload schema already ruled on its type, so
   *     this is a shape check, not a second validator.
   *
   * The binding is read STRUCTURALLY off the FROZEN `compiledConfig`, never from a schema row
   * (TASK-890 invariant 4): a tenant that edits its schema after publishing does not silently
   * change which field a published agent treats as identity.
   *
   * Everything the resolver refuses — 400 `USER_IDENTITY_INVALID` /
   * `USER_IDENTITY_DEPARTMENT_UNRESOLVED`, 404 `USER_IDENTITY_UNKNOWN` /
   * `USER_IDENTITY_NOT_USABLE`, 409 `USER_IDENTITY_AMBIGUOUS`, 409 seat quota — propagates
   * VERBATIM. This lane adds no translation layer: an integrator that has to fix its staff-id
   * mapping needs the resolver's own code, not a paraphrase of it.
   */
  /**
   * TASK-1059 C-0 / OD-8 / OD-9 — judge the `message` turn and the caller's narrative variables; an
   * off-scope piece is rendered EMPTY (left out of the prompt, never "missing"). Nothing in scope is
   * a 422 `CONTENT_BLOCKED_NOT_MEDICAL`; no verdict is a 503 `GUARDRAIL_UNAVAILABLE` (fail-closed).
   */
  private async judgeCallerInput(
    resolved: ResolvedAgent,
    tenantId: string,
    input: Record<string, unknown>,
    consultationId: string | undefined,
  ): Promise<Record<string, unknown>> {
    if (!this.contextJudge) return input;
    // The stored declarations carry the authored `type` (TASK-890 §3.6); the scope view does not type it.
    const declared = new Map(
      resolvedPromptVariableDeclarations(resolved.compiledConfig.resolvedPrompt).map((entry) => [entry.name, (entry as { type?: unknown }).type]),
    );
    const callerVariables = asRecord(input.variables);
    const items: ContextJudgeItem[] = [];
    const message = readTextAgentMessage(input);
    if (message?.trim()) items.push({ id: MESSAGE_JUDGE_ID, kind: 'caller_input', text: message });
    for (const [name, value] of Object.entries(callerVariables)) {
      const type = declared.get(name);
      if ((type === undefined || type === 'string') && isNarrative(value))
        items.push({ id: variableJudgeId(name), kind: 'caller_input', text: value });
    }
    if (items.length === 0) return input;
    let result;
    try {
      result = await this.contextJudge.judge({ tenantId, ...(consultationId ? { consultationId } : {}), items });
    } catch (error) {
      if (error instanceof ContextJudgeUnavailableError) {
        throw new ServiceUnavailableException({
          code: error.code,
          message: 'The safety guardrail is temporarily unavailable. Please retry shortly.',
          retryable: true,
        });
      }
      throw error;
    }
    if (result.refused) {
      throw new UnprocessableEntityException({
        code: 'CONTENT_BLOCKED_NOT_MEDICAL',
        message: 'The prompt was not classified as clinical content and was blocked by the guardrail.',
        retryable: false,
      });
    }
    if (result.excludedIds.length === 0) return input;
    const excluded = new Set(result.excludedIds);
    const judged: Record<string, unknown> = { ...input };
    if (excluded.has(MESSAGE_JUDGE_ID)) {
      if ('message' in judged) judged.message = '';
      if ('text' in judged) judged.text = '';
    }
    const variables = Object.fromEntries(
      Object.entries(callerVariables).map(([name, value]) => [name, excluded.has(variableJudgeId(name)) ? '' : value]),
    );
    if (input.variables !== undefined) judged.variables = variables;
    return judged;
  }

  private async resolveContextUserIdentity(resolved: ResolvedAgent, tenantId: string, input: Record<string, unknown>): Promise<string | null> {
    const serviceAccount = this.clsService?.get('serviceAccount') ?? null;
    if (!serviceAccount) return null;

    const binding = boundUserIdentityBinding(resolved);
    if (binding === null) return null;

    const staffId = identityValueOf(resolved, input.context, binding);
    if (staffId === undefined) return null;

    if (!this.userIdentity) {
      // Fail LOUD. An unwired resolver on a request that CARRIES a clinician is not the same
      // thing as a request without one: answering as though the field had not been sent would
      // run the agent under no acting user and leave no record that one was named.
      throw new ServiceUnavailableException({
        message: 'This agent binds a context schema that declares a user-identity field, but the identity resolver is not configured.',
        code: 'USER_IDENTITY_RESOLVER_UNAVAILABLE',
      });
    }

    // TASK-1115 — the clinician's name, read under the same shape rule as the staff id; omitted
    // when absent so a binding frozen before TASK-1115 resolves byte-identically.
    const name = identityNameOf(resolved, input.context, binding);
    const { userId, provisioned } = await this.userIdentity.resolveOrProvision({
      tenantId,
      staffId,
      ...(name ? { name } : {}),
      // D-9/OD-8 — an agent invocation names no department, so the resolver falls to the tenant's
      // `identity.autoProvision.departmentId` setting and fails closed when that is unset too.
      // `null` is this plane HAVING no department, never "any department will do".
      departmentId: null,
      provenance: {
        plane: 'agent-invocation',
        kindKey: binding.kindKey,
        field: binding.field,
        serviceAccountId: serviceAccount.id,
        ...(resolved.compiledConfig.contextSchema
          ? { schemaId: resolved.compiledConfig.contextSchema.schemaId, versionNumber: resolved.compiledConfig.contextSchema.versionNumber }
          : {}),
      },
    });

    // ATTRIBUTION, such as this plane has. `AgentInvocationService` broadcasts no sys-event and
    // writes no `AgentTrajectory` row — trajectories belong to the consultation and harness
    // lanes, and a standalone invocation is neither — so there is no existing durable record to
    // stamp an `actingUserId` onto, and minting one would give every invocation an audit row
    // nobody asked for. The DURABLE trail is the resolver's own `ResourceCreated` events (which
    // carry this `provenance`, service account included) plus `_metadata.provisioning` on the new
    // `User`; this line is the operational one. NEVER the staff id itself — it is the tenant's own
    // identifier for a person and may be PII (D-8), which is also why it never enters a username.
    this.logger.log({
      message: 'agent.invocation.identity_resolved',
      agentSlug: resolved.slug,
      agentVersionId: resolved.agentVersionId,
      tenantId,
      kindKey: binding.kindKey,
      field: binding.field,
      serviceAccountId: serviceAccount.id,
      actingUserId: userId,
      provisioned,
    });

    return userId;
  }

  /**
   * The provider-native id for this agent's primary model, or a NAMED refusal.
   *
   * Every provider `apps/text` serves is engine-served or cloud (lm-studio, ollama, vllm,
   * llama-cpp, azure, bedrock) and each routes by a vendor id, so a TEXT_GENERATION agent whose
   * row declares none cannot be invoked at all — which is what `toTextCandidate` already says by
   * DROPPING such a candidate, and what the publish gate says by refusing the publish. Saying it
   * here too keeps a version published before that gate from failing as an opaque upstream 502.
   *
   * 409 rather than 400: the caller's request is well formed; the agent's binding is not.
   */
  private requireWireModelId(resolved: ResolvedAgent): string {
    const wireModel = wireModelIdOf(resolved);
    if (wireModel) return wireModel;
    throw new ConflictException({
      message:
        `Agent '${resolved.slug}' binds model '${resolved.compiledConfig.model.slug}', which declares no wire model id, ` +
        `so there is nothing to send as the model name for provider '${resolved.compiledConfig.model.provider ?? '(none)'}'. ` +
        'Set `wireModelId` on the catalogue row, then re-resolve.',
      code: 'AGENT_MODEL_WIRE_ID_MISSING',
    });
  }

  /**
   * TASK-983 R9 — refuse an incomplete invocation ONCE, naming every placeholder it did not
   * supply and the request key each one belongs under.
   *
   * Selection-aware (`unresolvedPromptVariables` selects the composite's fragments over this
   * scope first): a conditional fragment this call excludes asks for nothing, so a body that
   * works is never refused for a branch it does not take.
   *
   * `suppliedUnder` is a MAP rather than one key, because a single prompt legitimately mixes
   * roots — `{{context.language}}`, `{{input.text}}` and a bare `{{tone}}` go to three different
   * places, and a scalar could only describe one of them. A path whose root no invocation can
   * supply (`vars.*`, `nodes.*` — workflow-only namespaces) is named in `missingVariables` and
   * carries no entry here: there is no key that would satisfy it, and inventing one would send
   * the caller to a field that does nothing.
   *
   * The per-path `PromptVariableUnresolvedError` mapping in {@link renderScoped} STAYS as the
   * defensive fallback: a `{ path }` binding is resolved while the scope is being built, which
   * is before this diff can run, and a malformed artifact must still refuse by name.
   */
  private assertPromptVariablesSupplied(
    agentSlug: string,
    resolvedPrompt: ResolvedAgent['compiledConfig']['resolvedPrompt'],
    scopeInput: {
      variables: Record<string, unknown>;
      input: Record<string, unknown>;
      trigger?: Record<string, unknown>;
      templateRef: string;
      variableDeclarations?: readonly PromptScopeVariableDeclaration[];
    },
  ): Record<string, unknown> {
    // The roots alone (`trigger` / `context` / `input`), with no variables — so nothing is
    // resolved yet and nothing can throw. This is the scope a BINDING is resolved against.
    const roots = buildPromptScope({ input: scopeInput.input, trigger: scopeInput.trigger, templateRef: scopeInput.templateRef });
    const { resolvable, unresolved } = splitBindings(scopeInput.variables, roots);
    // Built from the bindings that DO resolve, so the builder cannot raise and the template diff
    // below sees exactly what the render will see. A name whose binding failed is absent here,
    // which is correct: it is missing, and it is named by its PATH rather than by itself.
    const scope = buildPromptScope({ ...scopeInput, variables: resolvable });
    const failedNames = new Set(unresolved.map((binding) => binding.name));
    const missing = [
      ...unresolved.map((binding) => binding.path),
      // A bare `{{language}}` whose binding just failed is not a second finding — the caller
      // cannot supply `language`, it supplies `trigger.context.language`. Reporting both would
      // send them to a field that does not exist.
      ...unresolvedPromptVariables(resolvedPrompt, scope).filter((path) => {
        const [root, ...rest] = path.split('.');
        if (rest.length === 0) return !failedNames.has(root as string);
        if (root === 'variables' && rest.length === 1) return !failedNames.has(rest[0] as string);
        return true;
      }),
    ]
      .filter((path, index, all) => all.indexOf(path) === index)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (missing.length === 0) return scope;
    const boundNames = Object.keys(scopeInput.variables);
    const suppliedUnder: Record<string, PromptVariableSlot> = {};
    for (const path of missing) {
      const slot = promptVariableSlot(path, boundNames);
      if (slot !== null) suppliedUnder[path] = slot;
    }
    const where = missing.map((path) => `\`${path}\`${suppliedUnder[path] ? ` (send under \`${suppliedUnder[path]}\`)` : ''}`).join(', ');
    throw new BadRequestException({
      message:
        `Agent '${agentSlug}' instruction references ${missing.length} variable(s) this invocation does not supply: ${where}. ` +
        'Send each one under the request key named, or give the placeholder a `default("…")`. ' +
        'The full list is published as `requiredVariables` on `GET /api/v1/agents/' +
        `${agentSlug}\`.`,
      code: 'PROMPT_VARIABLES_MISSING',
      missingVariables: missing,
      suppliedUnder,
    });
  }

  /**
   * Render the agent's instruction through the ONE grammar (§3.2), turning its two named
   * failures into the 400 the caller can act on.
   *
   * A 400 rather than a 500 because both are the CALLER's: an unresolved placeholder means the
   * request did not supply what the agent's prompt declares, and a syntax error means the
   * published instruction is malformed (publish reports it as `PROMPT_TEMPLATE_SYNTAX`). Either
   * way nothing is sent upstream — a half-substituted prompt, or one carrying a literal
   * `{{…}}`, is the failure mode this grammar exists to end.
   */
  private renderScoped<T>(agentSlug: string, work: () => T): T {
    try {
      return work();
    } catch (error) {
      // TASK-947 (OD-6) — every fragment's condition was false or failed. Publish enforces an
      // unconditional base fragment, so this is the defensive half: an artifact published before
      // that rule, or hand-written, must be a NAMED refusal rather than a call to TEXT with no
      // system prompt at all. The excluded KEYS ride along (never a body, never a condition).
      if (error instanceof PromptCompositionEmptyError) {
        throw new BadRequestException({
          message: `Agent '${agentSlug}' selected no prompt fragment for this call: every fragment's condition was false or could not be evaluated.`,
          code: 'PROMPT_COMPOSITION_EMPTY',
          excluded: error.excluded.map((exclusion) => ({ key: exclusion.key, reason: exclusion.reason })),
        });
      }
      if (error instanceof PromptVariableUnresolvedError) {
        throw new BadRequestException({
          message: `Agent '${agentSlug}' instruction references ${error.paths.map((path) => `\`${path}\``).join(', ')}, which this invocation does not supply. Provide each under \`context\` / \`input\` / \`variables\`, or give the placeholder a \`default("…")\`.`,
          code: 'PROMPT_VARIABLE_UNRESOLVED',
          path: error.path,
          missingVariables: [...error.paths],
        });
      }
      if (error instanceof PromptTemplateSyntaxError) {
        // The parser's own message rides as a FIELD, never interpolated into a composed body:
        // `downstream-error-leak-sweep.test.ts` sweeps every call site in these two packages for
        // that shape because it is how a `host:port` reached a client once already. The structured
        // form is also what the draft bench raises (`AgentService.render`), so a caller sees one
        // code for one failure on both surfaces.
        throw new BadRequestException({
          message: `Agent '${agentSlug}' instruction is not a valid template.`,
          code: 'PROMPT_TEMPLATE_SYNTAX',
          detail: error.message,
        });
      }
      throw error;
    }
  }

  /** The agent-derived half of a TTS request; the gateway merges the tenant's TTS config + BYO overrides on top. */
  buildSpeechRequest(resolved: ResolvedAgent, input: Record<string, unknown>): AgentSpeechRequest {
    if (resolved.task !== 'TEXT_TO_SPEECH') {
      throw new BadRequestException(`Agent '${resolved.slug}' is a ${resolved.task} agent; speech applies to TEXT_TO_SPEECH agents only.`);
    }
    const parameters = asRecord(resolved.compiledConfig.parameters);
    const text = typeof input.text === 'string' ? input.text : undefined;
    const ssml = typeof input.ssml === 'string' ? input.ssml : undefined;
    if (!text && !ssml) throw new BadRequestException('Provide `text` or `ssml`.');
    if (ssml && parameters.ssml !== true) throw new BadRequestException('This agent does not accept SSML input.');
    const voice = typeof parameters.voice === 'string' ? parameters.voice : undefined;
    if (!voice) throw new BadRequestException(`Agent '${resolved.slug}' declares no voice.`);
    return {
      input: (ssml ?? text) as string,
      voice,
      ...(typeof parameters.format === 'string' && parameters.format !== 'ogg'
        ? { response_format: parameters.format as 'pcm' | 'wav' | 'mp3' }
        : {}),
      ...(typeof parameters.speed === 'number' ? { speed: parameters.speed } : {}),
      ...(typeof parameters.language === 'string' ? { language: parameters.language } : {}),
      // The ROUTED id when the row declares one; the slug otherwise. No refusal here: a
      // `built-in` TTS row (kokoro, indic-parler) legitimately declares none, and `apps/tts`
      // routes off `resolved_spec` rather than this field.
      model: wireModelIdOf(resolved) ?? resolved.compiledConfig.model.slug,
      ...(ssml ? { ssml: true } : {}),
    };
  }
}

/**
 * The agent's FROZEN context payload schema, or `null` when it binds none.
 *
 * Read structurally rather than off a typed field: `AgentCompiledConfig.contextSchema`
 * (`packages/types/src/agent.ts`) is landed by L8/L14 in the same wave as this file, and a
 * compiled config stamped before that column existed simply carries nothing here. Absent is
 * "no vocabulary declared", never "invalid".
 */
function boundContextPayloadSchema(resolved: ResolvedAgent): Record<string, unknown> | null {
  const payloadSchema = resolved.compiledConfig.contextSchema?.payloadSchema;
  return payloadSchema !== null && typeof payloadSchema === 'object' && !Array.isArray(payloadSchema)
    ? (payloadSchema as Record<string, unknown>)
    : null;
}

/**
 * TASK-950 (D-3) — the agent's FROZEN user-identity binding, or `null` when it declares none.
 *
 * Read structurally for the same reason {@link boundContextPayloadSchema} is: the key is landed
 * on `AgentCompiledConfig.contextSchema` by another lane, and a compiled config stamped before it
 * existed simply carries nothing. Absent is "this schema names no identity field", never
 * "invalid" — the marker is additive-optional by construction.
 *
 * A MALFORMED marker (missing or empty `kindKey`/`field`) also reads as absent rather than
 * raising: the publish gate is what refuses a bad marker, and a runtime that started 500ing on
 * artifacts published before that gate would take working agents down over a field they never used.
 */
function boundUserIdentityBinding(resolved: ResolvedAgent): UserIdentityBinding | null {
  // Through `asRecord` rather than a cast, so this compiles whether or not the declared
  // `AgentCompiledConfig.contextSchema` type has learned the key yet — the compiled config is
  // JSON on the wire either way.
  // TASK-1115 — the one frozen-binding reader, so the optional name fields come through too.
  return userIdentityBindingFromMarker(asRecord(resolved.compiledConfig.contextSchema).userIdentity);
}

/**
 * The identity value this invocation supplied, in EITHER shape the agent plane accepts.
 *
 * J3-5 is why there are two: a schema declaring ONE kind keyed `context` may be invoked with the
 * flat kind object (`{ consultant_id }`) or with the envelope (`{ context: { consultant_id } }`),
 * and `contextProblems` already validates both against the same schema. Reading only the envelope
 * would resolve the clinician for one of those callers and silently not for the other — the same
 * request, two different acting users. The envelope is tried first because it is the shape
 * `payloadSchemaFromDefinition` declares; the flat fallback applies ONLY under the sole-kind rule
 * and only when the marker names that kind, so no other schema's top-level key space is guessed at.
 */
function identityValueOf(resolved: ResolvedAgent, context: unknown, binding: UserIdentityBinding): string | undefined {
  const envelopeValue = extractUserIdentityValue(asRecord(context), binding);
  if (envelopeValue !== undefined) return envelopeValue;

  const payloadSchema = boundContextPayloadSchema(resolved);
  if (binding.kindKey !== CONTEXT_NAMESPACE_ROOT || soleContextKindSchema(payloadSchema) === null) return undefined;
  const value = asRecord(unwrapSingleKindContextPayload(payloadSchema, context))[binding.field];
  return typeof value === 'string' ? value : undefined;
}

/**
 * TASK-1115 — the clinician's name this invocation supplied, under EXACTLY the shape rule
 * {@link identityValueOf} applies to the staff id (envelope first; the flat form only under the
 * sole-kind rule), so the name and the identifier are always read from the same object.
 */
function identityNameOf(resolved: ResolvedAgent, context: unknown, binding: UserIdentityBinding): UserIdentityNameValue | undefined {
  const envelopeName = extractUserIdentityName(asRecord(context), binding);
  if (envelopeName !== undefined) return envelopeName;

  const payloadSchema = boundContextPayloadSchema(resolved);
  if (binding.kindKey !== CONTEXT_NAMESPACE_ROOT || soleContextKindSchema(payloadSchema) === null) return undefined;
  return extractUserIdentityName({ [binding.kindKey]: unwrapSingleKindContextPayload(payloadSchema, context) }, binding);
}

/**
 * TASK-930 §2.3 — `apps/nlp`'s wire entities in the AGENT's output vocabulary.
 *
 * The wire shape is `apps/nlp`'s `Entity` (`schemas/common.py`): `entity_type` / `confidence` /
 * `position.{start,end}`, plus enrichment fields (`umls_cui`, `icd_code`, `assertion`) that
 * belong to the clinical NER plane and are deliberately NOT re-exported here — the agent's
 * declared schema closes `additionalProperties`, so anything it does not name would be a
 * violation of the contract this agent published.
 *
 * A span with no resolvable OFFSETS is DROPPED rather than emitted with substituted ones: the
 * output schema requires `start`/`end` because a span the caller cannot locate in its own text
 * is not a finding, and a fabricated offset would highlight the wrong words in a clinical note.
 */
function mapNerEntities(raw: unknown, assertionComputed: boolean): AgentNerEntity[] {
  if (!Array.isArray(raw)) return [];
  const entities: AgentNerEntity[] = [];
  for (const item of raw) {
    const entity = asRecord(item);
    const position = asRecord(entity.position);
    const start = position.start;
    const end = position.end;
    if (typeof start !== 'number' || typeof end !== 'number') continue;
    entities.push({
      text: typeof entity.text === 'string' ? entity.text : '',
      label: typeof entity.entity_type === 'string' ? entity.entity_type : 'UNKNOWN',
      start,
      end,
      ...(typeof entity.confidence === 'number' ? { score: entity.confidence } : {}),
      // TASK-1114 OD-12 — additive: each is set only when the wire carried it.
      // TASK-1123 OD-3 — when the pass did not run the wire value is a schema default, not a finding.
      ...(assertionComputed && (AGENT_NER_ASSERTIONS as readonly unknown[]).includes(entity.assertion)
        ? { assertion: entity.assertion as AgentNerAssertion }
        : {}),
      ...(typeof entity.normalized_text === 'string' ? { normalizedText: entity.normalized_text } : {}),
      ...nerCodesOf(entity),
    });
  }
  return entities;
}

/** apps/nlp `Entity` code columns → `AgentNerCodes`, keeping only the codes the linker resolved. */
const NER_CODE_FIELDS: ReadonlyArray<readonly [keyof AgentNerCodes, string]> = [
  ['snomed', 'snomed_code'],
  ['icd', 'icd_code'],
  ['rxnorm', 'rxnorm_code'],
  ['loinc', 'loinc_code'],
  ['umls', 'umls_cui'],
];

function nerCodesOf(entity: Record<string, unknown>): { codes?: AgentNerCodes } {
  const codes: AgentNerCodes = {};
  for (const [key, wire] of NER_CODE_FIELDS) {
    const value = entity[wire];
    if (typeof value === 'string' && value.length > 0) codes[key] = value;
  }
  return Object.keys(codes).length > 0 ? { codes } : {};
}

/**
 * apps/nlp `Vitals` (`schemas/classification.py`) → `AgentNerVital[]`. The unit is the one the
 * wire field NAMES (`systolic` is mmHg, `temperature_c` is °C); a field this map does not know is
 * still relayed, without a unit. `null` when apps/nlp sent no vitals or every value was null.
 */
const NER_VITAL_UNITS: Readonly<Record<string, string>> = {
  systolic: 'mmHg',
  diastolic: 'mmHg',
  heart_rate: 'bpm',
  spo2: '%',
  temperature_c: '°C',
  weight_kg: 'kg',
};

function mapNerVitals(value: unknown): AgentNerVital[] | null {
  const vitals = asRecord(value);
  const out: AgentNerVital[] = [];
  for (const [name, reading] of Object.entries(vitals)) {
    if (typeof reading !== 'number' || !Number.isFinite(reading)) continue;
    const unit = NER_VITAL_UNITS[name];
    out.push({ name, value: reading, ...(unit ? { unit } : {}) });
  }
  return out.length > 0 ? out : null;
}

/**
 * TASK-930 §5 — the ONE `response_format` decision, in precedence order.
 *
 * An explicit `parameters.responseFormat` is the author's hyper-parameter and always wins,
 * including when it says "plain text". Only when the author expressed no opinion does the
 * agent's DECLARED `outputSchema` become the engine constraint — which is the whole point of
 * §5: the column stops being a promise the runtime never kept.
 *
 * `outputSchemaResponseFormat` (the shared contract rule, also applied by the harness and the
 * realtime lane) already returns `undefined` when `responseFormat` is set, so the two branches
 * cannot both fire; the explicit check is kept because `responseFormatOf` legitimately answers
 * `{}` for a malformed `json_schema` pair, and that silence must not be filled by the schema.
 */
function agentResponseFormat(slug: string, outputSchema: unknown, parameters: Record<string, unknown>): Record<string, unknown> {
  const explicit = responseFormatOf(parameters);
  if (Object.keys(explicit).length > 0) return explicit;
  if (parameters.responseFormat !== undefined) return {};
  const enforced = outputSchemaResponseFormat(slug, outputSchema, parameters);
  return enforced ? { response_format: enforced } : {};
}

function responseFormatOf(parameters: Record<string, unknown>): Record<string, unknown> {
  const format = parameters.responseFormat;
  if (format === 'json') return { response_format: { type: 'json' } };
  if (format === 'json_schema' && parameters.responseSchema && typeof parameters.responseSchema === 'object') {
    return { response_format: { type: 'json_schema', json_schema: parameters.responseSchema, strict: true } };
  }
  return {};
}
