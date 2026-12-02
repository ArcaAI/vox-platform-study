import { createHash, randomUUID } from 'node:crypto';
// TASK-1100: one ordering/dedup rule for the live note and the transcript record (lane L4).
import { mergeMicTimeline, type MicTimelineEntry } from '../transcript-record/mic-timeline';
import { hostname } from 'node:os';
import {
  ConflictException,
  forwardRef,
  HttpException,
  Inject,
  Injectable,
  Logger,
  type MessageEvent,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { ActionConfirmationService } from '../../settings-registry/action-confirmation.service';
import { ClsService } from 'nestjs-cls';
import { Observable, type Subscription } from 'rxjs';
import { NoteCitationPolicyService } from '../note-composition/note-citation-policy.service';
import { withLiveCitationPolicy } from './live-citation-strip';
import {
  AgentSessionKind,
  AgentStepStatus,
  AgentStepType,
  AiDeploymentKind,
  type ConsultationEntity,
  ConsultationEncounterRepository,
  ConsultationProcessing,
  ConsultationRepository,
  DepartmentRepository,
  ContextItemEntity,
  ContextItemFactory,
  ContextItemRepository,
  ContextItemType,
  DnaHouseStyleRepository,
  DnaWritingStyleReportRepository,
  DocumentSectionRepository,
  GuardrailItemStatus,
  GuardrailNoticeRepository,
  NamedEntityRepository,
  generateId,
  PromptTemplateRepository,
  WorkflowDefinitionRepository,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import { ConfigResolver } from '../../config-resolver';
import { IRedisCacheService } from '../../baseServices/redis';
import { IAgentTrajectoryService } from '../../agent-trajectory/IAgentTrajectoryService';
import type { CreateAgentTrajectoryStepInput } from '../../agent-trajectory/dto';
import { SecretsService } from '../../baseServices/_meta/secrets';
import {
  TENANTLESS,
  closedFlagTerminal,
  encryptPhiFields,
  internalServiceHeaders,
  resolveInternalAccessToken,
  sseFromRedisChannel,
} from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { RedisSubscriberService } from '../../stt/realtime/redisSubscriber.service';
import { StreamingAudioBridgeService } from '../../stt/streaming/streamingAudioBridge.service';
import {
  clipSpansToWindow,
  metadataInForce,
  parseMetadataMarks,
  STREAM_SESSION_MARKS_KEY_PREFIX,
  wallWindowOf,
} from '../../stt/streaming/stream-metadata-timeline';
import { declaredSpeakerRole, resolveSpeakerAttribution } from '../../stt/streaming/speaker-label';
import type { SpeakerRole, StreamSessionEcho, StreamingTranscriptMessage } from '../../stt/streaming/dto';
import type { ClockMark } from '@arcaai/types';
import {
  CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY,
  CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY,
  resolveCrossMicDedupPolicy,
  resolveSpeakerRoleDisplayLabels,
  type CrossMicDedupPolicy,
  type SpeakerRoleDisplayLabels,
} from '../../settings-registry/descriptors/stt-capture-group.descriptors';
import { validateRedactionRuleSet } from '../../dna-writing-style/redaction-rules';
import { renderDnaRedactionRulesText } from '../../dna-writing-style/redaction-rules-text';
import { mapTextGenerateResponse } from '../summary/text-generate';
import { HarnessPolicyService } from '../../harness-policy/harness-policy.service';
import type { TextSelection } from '../../harness-policy/harness-policy.service';
//  — the ONE reader of a node's `llmBinding`, shared with the durable
// interpreter's Python mirror (`nodes/_shared.py`'s `read_model_slug`).
import { AgentResolverService } from '../../agent/agent-resolver.service';
import { AgentVersionResolverService } from '../../agent/agent-version-resolver.service';
import { INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE, chainBudgetAllows, usageLegOfCandidate } from '../../agent/inference-policy';
import { providerOverridesBody } from '../../agent/text-generation-spec';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from '../../agent/platform-defaults-off.exception';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { mayWalkPastTextFailure, walkTextFallbacks } from '../../harness-policy/text-fallback-walk';
import { TextAgentResolverService } from '../../agent/text-agent-resolver.service';
import type { ResolvedTextCandidate, ResolvedTextGenerationSpec } from '../../agent/text-generation-spec';
// TASK-890 §3.2/§3.3 — the ONE prompt grammar and the ONE scope. The realtime and durable lanes
// render the SAME `core.agent` node, so they must render it the same way.
import {
  buildPromptScope,
  composeMessages,
  CORE_PALETTE_KEY,
  platformRules,
  PromptCompositionEmptyError,
  PromptTemplateSyntaxError,
  PromptVariableUnresolvedError,
  resolvedPromptVariableDeclarations,
  selectPromptFragments,
  type ComposableResolvedPrompt,
  type PromptScopeVariableDeclaration,
  type ComposeDataBlock,
  type ComposedMessages,
  type ExpressionValue,
} from '@arcaai/workflow-contract';
// TASK-1001 (owner decision 2026-09-23) — the platform-reserved key of a tenant's output-language
// policy fragment. Declared in `@arcaai/types` so the seed that attaches it and this lane that asks
// whether it was selected read ONE spelling.
import {
  EGRESS_REDACTION_UNAVAILABLE_REASON,
  OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY,
  isGuardrailHoldReason,
  isSpeakerRole,
  type GuardrailEvaluationItemRef,
  type GuardrailNotice,
} from '@arcaai/types';
// TASK-1050 W2g — the live lane's guardrail rules (correlation, notices, stops, exclusion), pure.
import {
  EMPTY_LIVE_EXCLUSION,
  LIVE_CLINICIAN_NOTES_REGION_KEY,
  LIVE_GUARDRAIL_NOTICE_EVENT,
  LIVE_SELF_NOTE_REGION_KEY,
  LIVE_TRANSCRIPT_REGION_KEY,
  liveCorrelationHeaders,
  liveExclusionSet,
  liveNoticeRecord,
  noticeDedupeKeys,
  redactionUnavailableNotice,
  regionItemsWire,
  textGuardrailStop,
  textResponseNotices,
  type LiveExclusionSet,
  type LiveGuardrailNoticeFrame,
  type LiveGuardrailStop,
  type LiveNoticeRecord,
  type LiveRegionItems,
} from './live-guardrail';
import { markGeneratedItemFromNotices } from '../../guardrail-notice/guardrail-generated-item';
import { markGeneratedItemFromOutputLanguage, noteOutputLanguageField, textOutputLanguageStatus } from '../shared/output-language-guard';
// TASK-1050 W2e — the ONE exclusion rule every composer applies (WITHHELD / BLOCKED resolved `item_excluded`).
import { guardrailKeepFilter } from '../../guardrail-notice/guardrail-item-exclusion';
import { IGuardrailHoldService, type GuardrailHoldService } from '../../guardrail-notice/guardrail-hold.service';
import { unwrapSingleKindContextPayload } from '../../consultation-context-schema/context-schema-definition';
// TASK-890 §3.13 (OD-E) — this lane posts straight to `apps/text` and recorded nothing.
import { IEntitlementsService } from '../../entitlements/IEntitlementsService';
import { IUsageLedgerService } from '../../usageLedger/IUsageLedgerService';
import { IComputeDeviceResolver } from '../../usageLedger/compute-device.resolver';
import type { ComputeAugmentedBatch } from '../../usageLedger/compute-units';
import type { UsageEventBatchInput } from '../../usageLedger/dto';
import { withUsageAttributes } from '../../usageLedger/usage-attributes';
import type { ComputeDevice, UsageAttributes } from '../../usageLedger/usage-attributes';
import { buildLlmUsageBatches, parseTextUsageDetail, resolveDeployment, toLedgerProvider, type TextUsageDetail } from '../summary/text-usage';
import { persistLiveNamedEntities } from '../shared/liveNamedEntity';
import { stampContentCounters } from '../shared/contentCounters';
import { IAiRoutingPolicyService } from '../../ai-routing-policy/IAiRoutingPolicyService';
import { ConsultationPipelineEvent, type ContextAddedPayload, type ContextRemovedPayload } from '../events';
import { STT_SESSION_SUPERSEDED_EVENT, type SttSessionSupersededEvent } from '../consultation/stt-session-superseded.event';
import {
  LiveDocEngineConfigResponse,
  LiveDocRealtimeCapabilitiesResponse,
  type LiveDocRealtimeAssignmentSource,
  LiveDocNodeDegradeResponse,
  LiveDocSessionStatsResponse,
  LiveDocSessionsListResponse,
  LiveSummaryEntityDto,
  LiveSummaryEventDto,
  LiveSummaryGroundednessDto,
  LiveSummaryVitalsDto,
  LiveSummaryStatsDto,
  LiveSummaryAgentDto,
  LiveHandoffResponse,
  type LiveHandoffRecord,
} from './dto';
// the harness inbound contract for interpreter summary text. Type-only: this
// service consumes the shape, never the harness module's runtime code.
import type { HarnessLiveAssistProposalDto, HarnessLiveSummaryRequest, HarnessRealtimeDeliveryAck } from '../harness/dto/realtime-delivery.dto';
// Lane R (R1) — the live clinician-assist feed. A RUNTIME import (unlike the type-only line
// above) because the grammar pass publishes its proposals through this service rather than
// re-implementing the two-branch snapshot fold beside it.
import { HarnessLiveAssistService } from '../harness/harness-live-assist.service';
import { DEFAULT_MAX_FINDINGS, parseImportantFindings } from './realtime/parse-findings';
import { groundEntitiesInNote, reconcileLiveEntitySets, sanitizeLiveEntities, type EntityHygieneOptions } from './realtime/entity-hygiene';
import { resolveNerModelSelection } from '../shared/resolveNerModelSelection';
import { verifyCorrectionProposals } from './realtime/verify-corrections';
import {
  buildRunningSummary,
  buildStructuredSummary,
  parseDocumentJson,
  parseDocumentSections,
  RUNNING_SUMMARY_TITLE,
} from './document-shape-parser';
import { repairOutputBudget, resolveOutputBudget } from './output-budget';
import { platformPiecesOf, type OutputContractPart, type SystemGovernanceHint } from '../../text-request/system-governance';
// TASK-943 — the SAME builder the summary path uses, so the two surfaces cannot drift on what an
// absent clinical variable means.
import { buildPreSummaryVariables } from '../prompt/pre-summary-variables';
// TASK-939 OD-2(a) — the turn contract: schema, parser, fold and the whole-document degrade.
import {
  applyTurn,
  buildTurnResponseFormat,
  parseTurnJson,
  turnInstruction,
  wholeDocumentAsTurn,
  type AppliedTurn,
  type TurnGrounding,
  type TurnRefusal,
  type TurnSectionWrite,
} from './realtime/turn-contract';
import { countScriptWrites } from './realtime/script-guard';
import {
  OUTPUT_LANGUAGE_DEFAULT,
  defaultOutputLanguageInstruction,
  platformOutputLanguage,
  readSpokenLanguageMode,
  resolveOutputLanguage,
  type OutputLanguage,
} from '../consultation/summary-language';
// TASK-951 D-3 — the visit type the CLIENT recorded at `open`, which wins over the parent-link
// derivation. Read through lane C's one reader so the marker's storage stays its business.
import { readRecordedVisitType } from '../consultation/open-markers';
// TASK-951 D-7 — the SAME cap the carried prior-visit summary is bounded by, applied here so a
// client-supplied history is a bounded prompt input rather than an unbounded one.
import { clientClinicalContextReaderFor, type ClientClinicalContext } from '../context/client-clinical-context';
import {
  resolveEarlierEncounters,
  resolveSameDayPrequel,
  resolveSameDayPrequelTimeZone,
  type SameDayPrequel,
  type SameDayPrequelSubject,
} from '../harness/same-day-prequel';
// TASK-932 — the visit type the realtime lane's `core.condition` guards branch on. The SHARED
// instance rather than an injected one: since TASK-882 `VisitTypeService` holds no state, takes
// no dependency and derives the answer from the consultation's own parent link, so the facade
// `ConsultationWorkflowDispatchService` falls back to is the same object either way.
import { DEFAULT_VISIT_TYPE_SERVICE } from '../visit-type/visit-type.service';
// the clinical-document SHAPE catalog. The live loop no longer knows
// what a SOAP note is: it resolves a COMPILED template once per session and
// reads its strict `responseFormat`, its section list and its prose instruction
// off that. Type-only for the artifacts, value import for the platform default
// (the fail-open tier) and the resolver port.
import type { CompiledDocumentTemplate } from '../../document-template/document-template-compiler';
import { compileDocumentTemplate } from '../../document-template/document-template-compiler';
import { SOAP_NOTE_SHAPE, SOAP_NOTE_SLUG } from '../../document-template/platform-document-shapes';
import {
  IDocumentTemplateService,
  type IDocumentTemplateService as IDocumentTemplateServicePort,
  type ResolvedDocumentTemplate,
} from '../../document-template/IDocumentTemplateService';
import { personalizationSubjectOf, workflowTierOfAssignmentSource } from '../../document-template/resolution/personalization-subject';
import {
  IDocumentTemplateResolutionService,
  IWritingStyleResolutionService,
  type ResolvedConsultationTemplate,
  type WorkflowTier,
} from '../../personalization/contracts';
import { readWorkflowTier } from '../workflow-dispatch/workflow-tier-marker';
import { refinalizeStateKey } from '../workflow-dispatch/encounter-refinalize';
import { ISummaryTriggerService, SUMMARY_TRIGGER_MANUAL_PENDING_REASON } from '../summary-trigger/summary-trigger';
import { dnaStyleReportIdOf, resolveWritingStyleThroughChain } from '../workflow-dispatch/refinalize-start-context';
import {
  DEFAULT_LIVE_TOOL_PLAN,
  ILiveAgentResolver,
  type FrozenLiveAgentSnapshot,
  type ILiveAgentResolver as ILiveAgentResolverPort,
  type PersistedLiveAgentLineage,
} from './live-agent.port';
import { LiveToolRegistry } from './live-tool-registry';
// the realtime graph executor. The flush no longer runs a hardcoded
// sequence; it walks a LANE, and which lane it walks is data.
import { GUARDRAIL_GROUNDEDNESS_TOOL } from './live-tool-registry';
// TASK-946 D6 — the CLOSED vocabulary of PHI-safe degrade codes, shared with the warm start.
import {
  LIVE_DEGRADE_FALLBACK,
  LIVE_DEGRADE_GUARDRAIL_BLOCKED,
  LIVE_DEGRADE_REDACTION_UNAVAILABLE,
  TRANSIENT_LIVE_DEGRADE_CODES,
  degradeCode,
  isContextWindowExceeded,
  repetitionPressureCode,
} from './degrade-codes';
import type { LmStudioServingKey } from '../../settings-registry/descriptors/lmstudio-serving.descriptors';
// TASK-1059 C-0 — the FROZEN runtime context-judge contract (implemented by the guardrail-context-judge lane).
import {
  ContextJudgeUnavailableError,
  IContextMedicalJudgeService,
  type ContextJudgeItem,
} from '../../guardrail-context-judge/IContextMedicalJudgeService';
import {
  DocumentSectionStore,
  sectionEncounterSeq,
  GuardMemo,
  reanchorAnnotations,
  PLATFORM_REALTIME_LANE,
  buildRealtimeLane,
  readAgentRef,
  realtimeCapabilityOf,
  realtimeDocumentTemplateSlug,
  realtimeNodeIsTogglable,
  // TASK-946 D2 — the lane's routing decision, evaluated at session start so the frozen note
  // SHAPE and the summary node that actually runs cannot disagree about the visit.
  resolveBranchHandles,
  runRealtimeLane,
  type RealtimeAgentRef,
  type RealtimeAgentTask,
  type RealtimeAudioSync,
  type RealtimeCapabilities,
  type RealtimeCapabilityKey,
  type RealtimeLane,
  type RealtimeNode,
  type RealtimeResolvedAgentView,
  type RealtimeRunResult,
  type RealtimeTranscriptSegment,
  type RealtimeTranscriptWord,
  type SectionPatchDto,
} from './realtime';
import { PRE_SUMMARY_EVENT, type PreSummaryEventDto, type PreSummaryStatus } from './realtime/dto/section-patch.dto';
import { ILivePreSummaryRunner, type ILivePreSummaryRunner as ILivePreSummaryRunnerPort } from './live-pre-summary.port';
import { readGoverningEngineMarker, tenantWorkflowGoverns } from '../governing-engine';
// lane A — the consultation's OWN workflow selection, durable from create.
import { readWorkflowSelectionMarker } from '../consultation/workflow-selection';
// The palette predicate the authorization gate and the selectable-set listing both call.
// Imported rather than restated: a third copy of "may this graph govern a consultation?" is
// exactly how the three answers would come apart.
import { consultationSelectionViolation } from '../workflow-dispatch/consultation-selection-policy';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY, CONSULTATION_GATE_DEFAULTS } from '../consultation-gates.constants';
import { IWorkflowAssignmentService } from '../../workflow-assignment/IWorkflowAssignmentService';
import { generateJsonWithRepair, looksLikeJsonObject, TruncatedGenerationError } from '../shared/bounded-json-repair';
import type { LiveSummarySectionDto } from './dto';
import {
  AGENTIC_CONTEXT_DEFAULTS,
  AGENTIC_CONTEXT_KEY_PREFIX,
  type AgenticTranscriptMode,
} from '../../settings-registry/descriptors/agentic-context.descriptors';
import {
  CONSULTATION_REALTIME_DEFAULTS,
  CONSULTATION_REALTIME_DURABLE_SNAPSHOT_MS_KEY,
  CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT,
  CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY,
  CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT,
  CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY,
  CONSULTATION_REALTIME_GROUNDEDNESS_MAX_RETRIES_KEY,
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT,
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY,
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX,
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MIN,
  CONSULTATION_REALTIME_GROUNDEDNESS_RETRY_BACKOFF_MS_KEY,
  CONSULTATION_REALTIME_GROUNDEDNESS_TIMEOUT_MS_KEY,
  CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_DEFAULT,
  CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY,
  CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX,
  CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MIN,
  CONSULTATION_REALTIME_HEARTBEAT_MS_KEY,
  CONSULTATION_REALTIME_STATS_TTL_SEC_KEY,
  CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_DEFAULT,
  CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY,
  CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MAX,
  CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MIN,
  CONSULTATION_REALTIME_TEXT_MAX_TOKENS_KEY,
  CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY,
} from '../../settings-registry/descriptors/consultation-realtime.descriptors';
import { CONSULTATION_OUTPUT_LANGUAGE_KEY } from '../../settings-registry/descriptors/consultation-output-language.descriptors';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { LIVE_DOC_GROUNDEDNESS_ENABLED_KEY } from '../../settings-registry/descriptors/feature-availability.descriptors';
import { TextRequestEnrichmentService } from '../../text-request/text-request-enrichment.service';
import { HarnessInternalService } from '../harness/harness-internal.service';
import { IConsultationLifecycleGate, IConsultationLifecycleGateToken } from '../lifecycle/IConsultationLifecycleService';
import { NOTE_INPUT_EXCEEDS_CONTEXT, SAFETY_CHECK_UNAVAILABLE, type NotePlanRef } from '../note-composition/note-plan.types';
import { clinicReadingTexts, dedupeHistoryTexts, estimatePromptTokens, historyLabel } from '../note-composition/prompt-hygiene';
import { liveVitalsStatedToday, vitalsAreHistory } from './live-vitals-stated-today';
import { fitLiveHistory, withoutRepeatedInstruction } from './live-prompt-fit';

// Moved beside its sibling `measuredVitalsOfThisVisit` (TASK-1079 r13); still public from here.
export { vitalsAreHistory } from './live-vitals-stated-today';

// F-28: defensive caps on the append-only `LiveSession.transcriptParts` buffer.
// A pathological/runaway session (mic left open past `stop()`) would otherwise
// grow it unbounded — windowing/truncation (see `bounded transcript cost`)
// only bounds what's SENT per flush, not the underlying array's growth. WARN
// once past this many finals (still fully served); refuse to append past the
// hard cap (protects process memory).
const TRANSCRIPT_PARTS_WARN_THRESHOLD = 10_000;
const TRANSCRIPT_PARTS_HARD_CAP = 50_000;

/**
 * Context kinds `handleContextAdded` was written for — human-authored notes
 * and attachments only. Mirrors `ContextService`'s `LIVE_CONTEXT_TYPES` gate
 * as it stood before the loop event plane widened `ContextAdded` emission to
 * TRANSCRIPT and STRUCTURED: this filter keeps this consumer's
 * input set unchanged by that widening, so transcripts/derived context never
 * get folded into the running summary via this path (transcripts already
 * drive the live session through `ingestSegment`, not this event).
 */
const LIVE_DOC_CONTEXT_TYPES = new Set<string>([ContextItemType.WORKNOTE, ContextItemType.CASE_NOTE, ContextItemType.ATTACHMENT]);

/**
 * the PLATFORM template, compiled once at module load.
 *
 * This is the FAIL-OPEN tier: what a session serves when no tenant template can
 * be resolved. It replaces the former `SOAP_OUTPUT_INSTRUCTION` constant, which
 * hardcoded four headings as a string literal and was therefore the reason a
 * tenant could not author a discharge summary at all. The four SOAP sections
 * still exist — as a ROW in the catalog (`SOAP_NOTE_SHAPE`), compiled by the
 * same compiler as anyone else's shape.
 */
/**
 * TASK-876 — a `core.agent` node's per-node overrides (`config.overrides`): prompt variables
 * and generation hyper-parameters within the agent's declared ranges. Malformed shapes read as
 * empty — the authoring schema is where a bad shape is refused.
 */
interface NodeOverrides {
  promptVariables: Record<string, unknown>;
  generation: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function nodeOverrides(config: Readonly<Record<string, unknown>> | undefined): NodeOverrides {
  const overrides = asRecord(config?.overrides);
  return { promptVariables: asRecord(overrides.promptVariables), generation: asRecord(overrides.generation) };
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * TASK-890 §3.2 — an unresolved prompt variable, raised so `callText` can tell it apart from a
 * provider outage.
 *
 * The fallback chain exists to survive an ENGINE failing. Every candidate renders the same
 * template against the same scope, so switching after a render failure would re-raise
 * identically while spending the flush's remaining budget: the node degrades on the first one,
 * with the path named.
 */
class LivePromptUnresolvedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LivePromptUnresolvedError';
  }
}

/**
 * TASK-1059 RC-6 — TEXT's `CONTEXT_WINDOW_EXCEEDED`, already CLASSIFIED (`context_overflow` or
 * `kv_exhausted`) where the prompt and the serving context are known.
 *
 * The message IS the code, because the graph executor keeps nothing of a node's error but its
 * message (`realtime-executor.ts`), and `degradeCode` passes a bare code through unchanged — so the
 * legacy catch and the graph degrade event land on the same answer. Before this the graph path
 * reported `generation_failed` for every 422. The transport error rides along as `cause`.
 */
class LiveContextWindowError extends Error {
  readonly code: string;
  constructor(code: string, cause: unknown) {
    super(code);
    this.name = 'LiveContextWindowError';
    this.code = code;
    (this as { cause?: unknown }).cause = cause;
  }
}

/** TASK-1059 RC-6 — the governed LM Studio context window (`lmstudio-serving.descriptors.ts`). */
const LM_STUDIO_CONTEXT_LENGTH_KEY: LmStudioServingKey = 'lmStudio.serving.contextLength';
/** The provider spellings LM Studio arrives under; only its context window is governed by the platform. */
const LM_STUDIO_PROVIDERS = new Set(['lm-studio', 'lmstudio']);
/**
 * TASK-1062 D-2 A — the admission-lane marker on every live-lane TEXT `/generate` call. TEXT admits a
 * live-marked `lm-studio` generation into the live lane's own budget (`lmStudio.serving.liveLaneSlots`),
 * so a live flush never queues behind finalize / pre-summary work on the user lane.
 */
const LIVE_LANE_HEADERS = { 'X-Hope-Lane': 'live' } as const;

/**
 * TASK-1059 C-0 — the size at which a transcript chunk sent to the context judge is SEALED.
 *
 * The judge's verdict cache is keyed by the digest of an item's text, so an item whose text changes
 * every flush is re-judged every flush. Finalized segments are therefore grouped, in arrival order,
 * into chunks that close once they reach this many characters and never change again: each flush
 * re-sends the sealed chunks of its window byte-identical (cache hits) and only the newest, still
 * open chunk is new. 600 characters also keeps a chunk well clear of the tiny regions whose lone
 * judging caused the TASK-1058 false refusals.
 */
const LIVE_JUDGE_CHUNK_MIN_CHARS = 600;

/** TASK-1059 C-0 — the stable judge item ids of the two prior-visit blocks this lane composes. */
const LIVE_JUDGE_PREVIOUS_VISITS_ID = 'previous_visits';
const LIVE_JUDGE_SAME_DAY_PREQUEL_ID = 'same_day_prequel';

/** TASK-1059 C-0 — one transcript chunk: `transcriptParts[start, end)`, sealed once full. */
interface LiveJudgeChunk {
  readonly start: number;
  end: number;
  chars: number;
  sealed: boolean;
}

/** TASK-1059 C-0 — what one flush composes after the context judge. */
interface LiveContextJudgement {
  /** Indices of `transcriptParts` whose chunk was judged out of scope. */
  readonly excludedParts: ReadonlySet<number>;
  /** The context-note ids judged out of scope. */
  readonly excludedNoteIds: ReadonlySet<string>;
  readonly previousVisitsInScope: boolean;
  readonly sameDayPrequelInScope: boolean;
  /** Set when the generation must not run: `refused`, or no verdict (fail closed). */
  readonly block?: Error;
}

/**
 * The §3.3 render scope a `core.agent` instruction is composed over on the REALTIME lane — built in
 * ONE place because two readers need it and must agree: {@link renderLivePrompt}, which renders the
 * instruction, and {@link outputLanguagePolicySelected}, which asks which fragments that render
 * will select. A `when` sees exactly what the template sees (TASK-947 §4.1), so the two cannot use
 * different scopes.
 *
 * TASK-947 R1 #1 — `context` is the J3-5 VIEW of the trigger (the single kind unwrapped when the
 * agent's frozen schema declares one), exactly as the invocation route, the bench and the durable
 * lane's `_prompt_scope` publish it. This lane was the one renderer that aliased the raw payload,
 * so `context.visit_type` selected a fragment on three lanes and was a silent `condition_error` on
 * this one. `trigger` stays the payload verbatim.
 *
 * Throws what `buildPromptScope` throws (an unresolvable `{ path }` binding).
 */
function livePromptScope(
  bindings: LivePromptBindings,
  agentSlug: string,
  trigger?: Readonly<Record<string, unknown>> | null,
  contextSchema?: ResolvedTextCandidate['contextSchema'],
): Record<string, unknown> {
  const context = trigger ? (unwrapSingleKindContextPayload(contextSchema?.payloadSchema ?? null, trigger) as Record<string, unknown>) : undefined;
  // TASK-1036 (lane B6b) — the node's overrides travel SEPARATELY so `buildPromptScope` renders a
  // `{{…}}` override against the run scope instead of binding it literally (node still wins).
  return buildPromptScope({
    variables: bindings.variables,
    overrides: bindings.overrides,
    // TASK-1036 OD-10 — an absent OPTIONAL declared variable renders `""` (or its default).
    variableDeclarations: bindings.variableDeclarations,
    trigger,
    context,
    templateRef: `agent:${agentSlug}`,
  });
}

/**
 * The agent's own `instruction.variables` and the node's `overrides.promptVariables`, kept apart,
 * plus the variable declarations the candidate's frozen prompt carries (OD-10).
 */
interface LivePromptBindings {
  readonly variables: Record<string, unknown>;
  readonly overrides: Record<string, unknown>;
  readonly variableDeclarations: readonly PromptScopeVariableDeclaration[];
}

function livePromptBindings(
  instruction: Record<string, unknown>,
  overrides: NodeOverrides,
  resolvedPrompt: ComposableResolvedPrompt,
): LivePromptBindings {
  return {
    variables: asRecord(instruction.variables),
    overrides: overrides.promptVariables,
    variableDeclarations: resolvedPromptVariableDeclarations(resolvedPrompt),
  };
}

/**
 * TASK-1001 (owner decision 2026-09-23) — is the tenant's OUTPUT-LANGUAGE policy fragment SELECTED
 * for this candidate's generation?
 *
 * "Selected" in exactly `composePrompt`'s sense, and computed by the same function over the same
 * scope: the candidate's frozen composite carries a fragment under the platform-reserved
 * `OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY`, and its `when` is absent or held for THIS call. A policy
 * whose condition is false or cannot be evaluated is NOT selected — `composePrompt` excludes it, so
 * nothing in the rendered instruction states a language, and the platform default must.
 *
 * Read off the FROZEN artifact (`compiledConfig.resolvedPrompt`), because that is what the call
 * renders: publish freezes each fragment's text into the agent, so the answer is about the version
 * that will actually run, not about the shared template row today.
 *
 * `false` for the two single-body forms and for a candidate with no instruction — neither can carry
 * a fragment. `false`, too, when the scope cannot be built (an unresolvable binding): the render of
 * the same scope then degrades the node anyway, so no generation reads the answer.
 */
function outputLanguagePolicySelected(
  candidate: ResolvedTextCandidate,
  overrides: NodeOverrides,
  trigger?: Readonly<Record<string, unknown>> | null,
): boolean {
  const instruction = asRecord(candidate.instruction);
  const source = liveCandidatePromptSource(candidate.resolvedPrompt, instruction);
  if (!source || source.source !== 'composite') return false;
  // Same guard `composePrompt` applies: a malformed composite with no list selects nothing.
  const fragments = Array.isArray(source.fragments) ? source.fragments : [];
  try {
    // The variables `callTextCandidate` renders with — the agent's own, the node's overrides on top.
    const scope = livePromptScope(
      livePromptBindings(instruction, overrides, candidate.resolvedPrompt),
      candidate.agent.slug,
      trigger,
      candidate.contextSchema,
    );
    return selectPromptFragments(fragments, scope).selected.some((fragment) => fragment.key === OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY);
  } catch {
    return false;
  }
}

/**
 * Render an agent instruction on the REALTIME lane through the ONE grammar (§3.2), over the
 * §3.3 scope.
 *
 * This lane has no `core.variable` handler (`realtime-node-registry.ts`), so it publishes no
 * `vars` / `nodes` roots: binding those to empty objects would claim the run has them and that
 * every field is missing, which is a different — and more misleading — finding than "this lane
 * declares none".
 *
 * TASK-943 — it DOES publish `trigger` now, and must. The seeded agents bind their clinical
 * variables by path (`{ path: 'trigger.context.language' }`), so with no trigger root every one of
 * them was unresolvable and `core.agent` failed closed on the first: the realtime case note never
 * generated at all. The objection the paragraph above records was to binding the root to an EMPTY
 * object — asserting a trigger whose fields are all missing. Supplying the values the session
 * actually has (and, for the fields the v2 data model has no store for, the absence values the
 * workflow's own trigger schema DECLARES) answers that objection rather than overriding it: absent
 * `trigger` still means "this lane has no trigger", and that is now only true of a caller that
 * passes none.
 *
 * TASK-947 §4.1 — the render goes through `composeMessages` (and through it `composePrompt`),
 * which is what makes a COMPOSITE artifact select its fragments over THIS scope (built once, before
 * any condition), render each fragment on its own and join them. A fragment names itself in an
 * error as `agent:<slug>#<key>`, so an unresolved variable inside one still degrades the node with
 * the PATH named, exactly as §3.2 requires.
 */
function composeLiveMessages(
  resolvedPrompt: ComposableResolvedPrompt,
  bindings: LivePromptBindings,
  agentSlug: string,
  parts: LivePromptParts,
  corrective?: string,
  trigger?: Readonly<Record<string, unknown>> | null,
  contextSchema?: ResolvedTextCandidate['contextSchema'],
): LiveComposedMessages {
  try {
    // Scope construction is INSIDE the try: a `{ path }` binding is resolved through the same
    // grammar, so an unresolvable binding raises here and must degrade the node with the path
    // named rather than escape as an unhandled error.
    const scope = livePromptScope(bindings, agentSlug, trigger, contextSchema);
    return composeLivePromptParts(resolvedPrompt, scope, `agent:${agentSlug}`, parts, corrective);
  } catch (error) {
    if (error instanceof PromptVariableUnresolvedError) {
      throw new LivePromptUnresolvedError(`core.agent: prompt_variable_unresolved: ${error.paths.join(', ')} (agent '${agentSlug}')`);
    }
    if (error instanceof PromptTemplateSyntaxError) {
      throw new LivePromptUnresolvedError(`core.agent: prompt_template_syntax: ${error.message} (agent '${agentSlug}')`);
    }
    // OD-6, defensive: publish refuses a composite with no unconditional fragment, so reaching
    // here means every fragment's condition was false or unevaluable. Degrading on the FIRST
    // candidate is the same reasoning the two errors above carry — every candidate of this node
    // composes against the same scope and would answer identically.
    if (error instanceof PromptCompositionEmptyError) {
      throw new LivePromptUnresolvedError(`core.agent: prompt_composition_empty (agent '${agentSlug}')`);
    }
    throw error;
  }
}

/**
 * TASK-947 — the candidate's prompt SOURCE in the ONE shape `composePrompt` reads, or `null` when
 * the candidate carries no instruction body at all (the caller then sends
 * `LIVE_DOCUMENT_SYSTEM_PROMPT`, exactly as before).
 *
 * The pre-947 read was `resolvedPrompt?.content ?? instruction.systemPrompt`, guarded on the RAW
 * string's truthiness — an artifact with an empty body falls to the platform prompt. That guard is
 * preserved verbatim for the two single-body forms, and deliberately NOT applied to a composite:
 * a composite's `content` is only the STATIC PROJECTION (OD-3), so a list whose fragments are all
 * conditional carries an EMPTY projection and must still compose, not fall through to a platform
 * prompt the tenant never authored.
 */
function liveCandidatePromptSource(resolvedPrompt: ComposableResolvedPrompt, instruction: Record<string, unknown>): ComposableResolvedPrompt {
  if (resolvedPrompt && resolvedPrompt.source === 'composite') return resolvedPrompt;
  const content = resolvedPrompt?.content ?? (typeof instruction.systemPrompt === 'string' ? instruction.systemPrompt : null);
  return content ? { source: 'inline', content } : null;
}

/**
 * One live turn's prompt, before composition: the per-flush INSTRUCTIONS (the template's stable
 * lead-in, the turn directive, the operating frame and the turn contract — tenant-governed or
 * platform-authored text) and the per-flush DATA (transcript, the note so far, the clinician's and
 * the client's material), each a delimited block in the user message.
 *
 * The blocks keep the order the single user prompt used to carry them in — the stable lead-in's
 * prefix-cache ordering — and the instructions keep theirs.
 */
export interface LivePromptParts {
  /** The instruction parts joined — the same text `instructionParts` composes into the system message. */
  readonly instructions: string;
  /**
   * TASK-1047 FC-2 — the instructions as STATIC, KEYED parts, each one CONTRACT piece of the system
   * message. Template-, language- and platform-derived text only; never a runtime value.
   */
  readonly instructionParts: readonly OutputContractPart[];
  readonly blocks: readonly ComposeDataBlock[];
  /**
   * The per-call prompt budget (estimated tokens, `agentic.context.realtimePrompt.maxTokens`) this
   * turn must fit; absent or 0 = unbounded. Enforced at composition, where the whole prompt is known.
   */
  readonly promptTokenBudget?: number;
}

/** One composed live turn, with the turn parts it was ACTUALLY composed from (governance digests read these). */
export type LiveComposedMessages = ComposedMessages & { readonly parts: LivePromptParts };

/** TASK-1047 — the contract parts one live call composes: the turn's parts, then the corrective. */
function liveContractParts(parts: LivePromptParts, corrective?: string): OutputContractPart[] {
  const trimmed = corrective?.trim();
  return [...(parts.instructionParts ?? []), ...(trimmed ? [{ key: 'live-corrective', text: trimmed }] : [])];
}

/**
 * TASK-1047 FC-4 — the egress hint for one live call: the composer's governance of the system it
 * composed, the PLATFORM / CONTRACT pieces it emitted (registered in the background), and the tenant.
 */
function liveSystemGovernance(
  composed: ComposedMessages,
  parts: LivePromptParts,
  corrective: string | undefined,
  tenantId: string,
): SystemGovernanceHint {
  return {
    governance: composed.governance ?? null,
    platformPieces: platformPiecesOf({ platformRules: platformRules(), contractParts: liveContractParts(parts, corrective) }),
    tenantId,
  };
}

/**
 * The ONE composition of a live turn: platform rules → the agent's instruction → the turn's
 * instructions (+ the bounded corrective, last, so the stable layers stay byte-identical between
 * an original call and its repair) in the SYSTEM message; the turn's data in the USER message.
 *
 * Two fits, both deterministic for a session (so the prefix cache still hits): the stable lead-in
 * drops what the rendered instruction already says (`withoutRepeatedInstruction`), and a turn over
 * its `promptTokenBudget` has its history trimmed, oldest record first (`fitLiveHistory`). The
 * returned `parts` are the ones composed — the governance hint must be built from them.
 */
export function composeLivePromptParts(
  resolvedPrompt: ComposableResolvedPrompt,
  scope: Readonly<Record<string, unknown>>,
  templateRef: string,
  parts: LivePromptParts,
  corrective?: string,
): LiveComposedMessages {
  const compose = (turn: LivePromptParts): ComposedMessages =>
    composeMessages({
      platformRules: platformRules(),
      resolvedPrompt,
      scope,
      // TASK-1047 FC-2 — static keyed parts; the corrective last, so the stable layers stay
      // byte-identical between an original call and its repair.
      outputContractParts: liveContractParts(turn, corrective),
      dataBlocks: turn.blocks,
      templateRef,
      // TASK-1036 OD-10 — a whitespace-only block is dropped, not sent as an empty section.
      dropEmptyBlocks: true,
    });
  const renderedInstruction = composeMessages({ platformRules: '', resolvedPrompt, scope, templateRef }).system;
  let turn = withoutRepeatedInstruction(parts, renderedInstruction);
  let composed = compose(turn);
  const budget = parts.promptTokenBudget ?? 0;
  if (budget > 0) {
    const excess = estimatePromptTokens(composed.system) + estimatePromptTokens(composed.user) - budget;
    const fitted = fitLiveHistory(turn, excess);
    if (fitted !== turn) {
      turn = fitted;
      composed = compose(turn);
    }
  }
  return { ...composed, parts: turn };
}

/**
 * TASK-1049 F3 (TASK-1050 W2g) — ONE composition for the live lane's side calls (grammar, findings):
 * platform rules → the governed instruction (a node's approved template body,
 * or static CONTRACT parts) in the SYSTEM message, the clinical text as EXTERNAL_DATA blocks in the
 * USER message. These calls used to send the clinical text as the raw prompt, which TEXT screens as a
 * blocking INSTRUCTION region on every call; a data block is screened as DATA.
 *
 * The instruction body renders through the one grammar in pointer mode. A node prompt that carries a
 * placeholder this call cannot bind degrades the node by name (`<label>_prompt_unrenderable`), never a
 * prompt sent with a literal `{{…}}` — the same refusal the main flush makes.
 */
function composeLiveDataCall(input: {
  tenantId: string;
  templateRef: string;
  blocks: readonly ComposeDataBlock[];
  /** A node's governed prompt body (TEMPLATE_BODY piece). */
  instruction?: string;
  instructionLabel?: string;
  /** Static platform-authored instruction parts (CONTRACT pieces), registered in the background. */
  contractParts?: readonly OutputContractPart[];
}): { prompt: string; system: string; systemGovernance: SystemGovernanceHint } {
  let composed: ComposedMessages;
  try {
    composed = composeMessages({
      platformRules: platformRules(),
      resolvedPrompt: input.instruction ? { source: 'inline', content: input.instruction } : null,
      scope: buildPromptScope({}),
      ...(input.contractParts && input.contractParts.length > 0 ? { outputContractParts: input.contractParts } : {}),
      dataBlocks: input.blocks,
      templateRef: input.templateRef,
      dropEmptyBlocks: true,
    });
  } catch (error) {
    if (error instanceof PromptVariableUnresolvedError || error instanceof PromptTemplateSyntaxError) {
      throw new Error(`${input.instructionLabel ?? 'live'}_prompt_unrenderable`);
    }
    throw error;
  }
  return {
    prompt: composed.user,
    system: composed.system,
    systemGovernance: {
      governance: composed.governance ?? null,
      platformPieces: platformPiecesOf({ platformRules: platformRules(), contractParts: input.contractParts ?? [] }),
      tenantId: input.tenantId,
    },
  };
}

const PLATFORM_TEMPLATE: ResolvedDocumentTemplate = Object.freeze({
  templateId: null,
  slug: SOAP_NOTE_SLUG,
  versionNumber: null,
  documentTemplateVersionId: null,
  compiled: compileDocumentTemplate(SOAP_NOTE_SHAPE),
});

/**
 * The stable, prefix-cache-friendly lead-in for ONE template.
 *
 * Derived rather than written out, so the prose instruction a prose-only
 * provider receives and the strict `json_schema` a structured provider is
 * decoded against are provably the same document. The hand-maintained pair they
 * replace could drift, and a drift there is silent: the model is told one thing
 * and constrained to another.
 */
function buildStableUserPrefix(compiled: CompiledDocumentTemplate): string {
  return (
    'You are assisting a clinician during a live consultation, maintaining a concise, factual ' +
    `running clinical note structured as "${compiled.title}". ` +
    compiled.promptInstruction
  );
}

/**
 * stable, prefix-cache-friendly lead-in for the live TEXT
 * user prompt. This block is BYTE-IDENTICAL on every flush of a session (first
 * flush AND every subsequent update flush), so a prefix-cache engine (vLLM /
 * llama.cpp `cache_prompt`) reuses the KV cache of the stable prefix instead of
 * re-prefilling a mode-specific directive. `buildTextUserPrompt` emits the blocks
 * in the order `[stable system] + [transcript-so-far] + [current note] +
 * [delta instruction]`, keeping the variable, mode-specific directive LAST.
 */
export const LIVE_DOCUMENT_STABLE_SYSTEM_PREFIX = buildStableUserPrefix(PLATFORM_TEMPLATE.compiled);

/**
 * The TEXT `system_prompt` for the live running-note call.
 *
 * LIFTED VERBATIM out of the inline `callText` literal — the bytes
 * are unchanged (the paired sha256 guards in `live-soap-prompt-checksum.test.ts`
 * and `system-live-soap-default-checksum.test.ts` pin them, and C2's seed
 * carries the identical string under `metaData.promptConfig.systemPrompt`).
 * Exported because it is now tier 3 of the live chain: the fail-open source a
 * session freezes when no governed template can be resolved.
 */
export const LIVE_DOCUMENT_SYSTEM_PROMPT =
  'You are a clinical documentation assistant generating an in-progress, structured clinical running note. ' +
  'Be concise and faithful to the transcript; never fabricate findings.';

/**
 * TASK-1000 OD-5 — bounds on the recovery shrink applied to the per-flush delta cap.
 *
 * `MAX_SHRINK` of 8 is where halving stops: past that the delta is small enough that a model
 * still unable to answer is not going to be rescued by a smaller one, and the flush should keep
 * failing visibly rather than degrade into sending a sentence at a time. `MIN_CHARS` is the hard
 * floor beneath the division, so the cap can never reach zero and stall the cursor.
 */
const LIVE_DELTA_MAX_SHRINK = 8;
const LIVE_DELTA_MIN_CHARS = 1500;

/**
 * Safety cap on the transcript delta sent per flush (sliding-window fallback):
 * the incremental prompt only sends new transcript since the last successful
 * flush, but if TEXT keeps failing the un-flushed delta grows — this bounds it
 * so a busy/failing session can't send an unbounded prompt.
 *
 * This former hardcoded constant is now the
 * `agentic.context.liveDelta.maxChars` settings-registry knob. The value is
 * resolved onto `this.contextLiveDeltaMaxChars` in the constructor (env override
 * → registry code default) so the cap is admin-controllable.
 */

/**
 * Atomic single-owner lock scripts. Redis serialises each Lua
 * body, so `acquire` is a true compare-and-set — two instances racing to own one
 * consultation can never both win (unlike the old unconditional `SET`). `release`
 * and `renew` are fenced: they touch the key only while its value is still THIS
 * instance's id, so a non-owner can neither free nor refresh the real owner's
 * lock. The `-- live-doc:lock:*` tag lets the unit test's cache mock dispatch
 * without parsing Lua. KEYS[1]=lockKey, ARGV[1]=instanceId, ARGV[2]=ttlSeconds.
 */
const LOCK_ACQUIRE_SCRIPT = `-- live-doc:lock:acquire
local cur = redis.call('GET', KEYS[1])
if cur == false or cur == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
  return 1
end
return 0`;

const LOCK_RELEASE_SCRIPT = `-- live-doc:lock:release
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

const LOCK_RENEW_SCRIPT = `-- live-doc:lock:renew
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return 0`;

/**
 * Take the owner lock over from a holder that is GONE (its registration expired, or it did not answer
 * a forwarded start). Compare-and-set against the holder that was observed, so two instances taking
 * over at once cannot both win, and a lock that moved to a live owner meanwhile is left alone.
 * KEYS[1]=lockKey, ARGV[1]=observed holder ('' = none), ARGV[2]=instanceId, ARGV[3]=ttlSeconds.
 */
const LOCK_TAKEOVER_SCRIPT = `-- live-doc:lock:takeover
local cur = redis.call('GET', KEYS[1])
if cur == false or cur == ARGV[1] or cur == ARGV[2] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
  return 1
end
return 0`;

/**
 * The owner REGISTRY (which instance holds a consultation's live session, for routing). Fenced the
 * same way as the lock: an instance writes or clears the registration only while it is absent or
 * already its own. The value is a JSON record that carries the instance id, so the fence is a plain
 * substring match. KEYS[1]=ownerKey, ARGV[1]=instanceId, ARGV[2]=record JSON, ARGV[3]=ttlSeconds,
 * ARGV[4]=the instance id of a GONE owner this instance just took the lock over from ('' = none),
 * whose registration may be replaced.
 */
const OWNER_PUT_SCRIPT = `-- live-session:owner:put
local cur = redis.call('GET', KEYS[1])
if cur == false or string.find(cur, ARGV[1], 1, true) or (ARGV[4] ~= '' and string.find(cur, ARGV[4], 1, true)) then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
  return 1
end
return 0`;

const OWNER_CLEAR_SCRIPT = `-- live-session:owner:clear
local cur = redis.call('GET', KEYS[1])
if cur and string.find(cur, ARGV[1], 1, true) then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/** Who holds a consultation's live session — `live-session:owner:<consultationId>`. */
interface LiveSessionOwnerRecord {
  instanceId: string;
  /** The host (pod) name, for operators reading Redis; routing uses `instanceId`. */
  podId: string;
  sessionId: string | null;
  encounterSeq: number | null;
  at: string;
}

/**
 * A request forwarded to the owning instance over the consultation's control channel, answered with
 * `{ type: 'owner.reply', requestId, ok }` on `replyChannel`:
 *  - `stop.request` — perform the whole stop (snapshot, handoff, `closed`) there;
 *  - `start.request` — a start / STT re-bind reached another instance: re-bind the owner's session
 *    to `sessionId` (the lifecycle already superseded the previous STT session by its durable
 *    binding, so the owner does not announce it a second time).
 */
interface ForwardedOwnerRequest {
  type: 'stop.request' | 'start.request';
  requestId: string;
  replyChannel: string;
  targetInstanceId: string;
  persistSnapshot?: boolean;
  sessionId?: string;
  /** TASK-1100 — a start that bound a capture group: the owner re-binds to the whole group. */
  captureGroup?: LiveCaptureGroup;
}

/**
 * TASK-1100 L7b — a usable capture group, or `undefined`. Defensive because it also arrives over the
 * cross-instance control channel: members without a session id are dropped, a repeated session id
 * is kept once, and a group left with no member is no group (the caller falls back to `sessionId`).
 */
function validCaptureGroup(group: unknown): LiveCaptureGroup | undefined {
  if (typeof group !== 'object' || group === null) return undefined;
  const { captureGroupId, members } = group as Partial<LiveCaptureGroup>;
  if (typeof captureGroupId !== 'string' || captureGroupId.length === 0 || !Array.isArray(members)) return undefined;
  const seen = new Set<string>();
  const valid: LiveCaptureMember[] = [];
  for (const member of members as Array<Partial<LiveCaptureMember> | null | undefined>) {
    if (typeof member?.sessionId !== 'string' || member.sessionId.length === 0 || seen.has(member.sessionId)) continue;
    seen.add(member.sessionId);
    valid.push({
      sessionId: member.sessionId,
      ...(typeof member.micId === 'string' && member.micId.length > 0 ? { micId: member.micId } : {}),
      ...(isSpeakerRole(member.speakerRole) ? { speakerRole: member.speakerRole } : {}),
    });
  }
  return valid.length > 0 ? { captureGroupId, members: valid } : undefined;
}

/**
 * TASK-1100 L7b — the group a `sessionIds`-only start names (2+ distinct ids; else `undefined`, the
 * single `sessionId` path). The group id is the attached group's when the start names one of its
 * members, else a pending id until a member's binding names the real one.
 */
function captureGroupFromSessionIds(sessionIds: unknown, attached: LiveCaptureGroupState | undefined): LiveCaptureGroup | undefined {
  if (!Array.isArray(sessionIds)) return undefined;
  const ids = [...new Set(sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (ids.length < 2) return undefined;
  const captureGroupId = attached && ids.some((id) => attached.taps.has(id)) ? attached.captureGroupId : `${PENDING_CAPTURE_GROUP_PREFIX}${ids[0]}`;
  return { captureGroupId, members: ids.map((sessionId) => ({ sessionId })) };
}

/** TASK-1100 L7b — the group a live session currently streams, in the shape a start names it. */
function captureGroupOf(state: LiveCaptureGroupState): LiveCaptureGroup {
  return {
    captureGroupId: state.captureGroupId,
    members: [...state.taps.values()].map((tap) => ({
      sessionId: tap.sessionId,
      ...(tap.micId ? { micId: tap.micId } : {}),
      ...(tap.speakerRole ? { speakerRole: tap.speakerRole } : {}),
    })),
  };
}

/**
 * The STT session a transcript part's `segmentKey` (`<sttSessionId>:<utteranceIndex>`) is formed
 * with: the member's own session for a capture-group final, the session's current one otherwise
 * (unchanged for every ungrouped final).
 */
function segmentKeySessionId(sessionId: string | undefined, segment: LiveTranscriptSegment | undefined): string | undefined {
  return segment?.captureGroupId ? segment.sttSessionId : sessionId;
}

/** A capture-group final as a {@link MicTimelineEntry}: its arrival is its `segmentSeq` (and id). */
function liveMicEntry(segment: LiveTranscriptSegment, arrival: number): MicTimelineEntry & { arrival: number } {
  return {
    id: String(arrival),
    arrival,
    segmentSeq: arrival,
    text: segment.text,
    ...(segment.captureGroupId ? { captureGroupId: segment.captureGroupId } : {}),
    ...(segment.micId ? { micId: segment.micId } : {}),
    ...(segment.wallStartMs === undefined ? {} : { wallStartMs: segment.wallStartMs }),
    ...(segment.wallEndMs === undefined ? {} : { wallEndMs: segment.wallEndMs }),
    ...(segment.levelDbfs === undefined ? {} : { levelDbfs: segment.levelDbfs }),
  };
}

/** The synthetic group id a `sessionIds`-only start uses until a member's binding names the real one. */
const PENDING_CAPTURE_GROUP_PREFIX = 'pending:';

/** The capture-group fields of a member's binding meta record (`stream-session-meta:<id>`, written by the gateway). */
const STREAM_SESSION_META_KEY_PREFIX = 'stream-session-meta:';

/**
 * A5 — the client's declared `speaker_label`, when it declared one and it is usable.
 *
 * Defensive by necessity: `metadata` is an arbitrary object an integration declared, validated
 * only against the tenant's `stream` context schema (which does not require this field). A
 * non-string, or a blank one, is NOT a speaker — returning it would put `""` or `[object Object]`
 * where the note expects a name.
 */
function declaredSpeakerLabel(metadata: Record<string, unknown> | undefined): string | undefined {
  const label = metadata?.speaker_label;
  return typeof label === 'string' && label.trim().length > 0 ? label : undefined;
}

/**
 * A live transcript segment fed into the watcher.
 *
 * Everything below `segmentId` is the CORRELATION the STT wire has always carried
 * (`SttTranscriptResult`) and this service used to discard at the door: `attachSttStream` read
 * `msg.text` and nothing else, so by the time a transcript reached the graph lane it was a string
 * with no way back to the audio that produced it. Optional, because a caller that genuinely has
 * only text (a manual ingest, a test) must stay able to say so — and because an engine that does
 * not diarize or does not report word timings should be silent rather than emit a zero a consumer
 * would read as a measurement.
 */
export interface LiveTranscriptSegment {
  text: string;
  isFinal: boolean;
  segmentId?: string;
  /** Seconds from the start of the STT capture, as the engine reported them. */
  startTime?: number;
  endTime?: number;
  /** The PRODUCER's utterance ordinal — what pairs a `gloss` with the final it translates. */
  utteranceIndex?: number;
  /** The GATEWAY's monotonic transcript sequence — what a dropped socket resumes from. Not `utteranceIndex`. */
  seq?: number;
  speaker?: string;
  speakerConfidence?: number;
  language?: string;
  resultType?: 'segment' | 'gloss';
  stableChars?: number;
  inferenceMs?: number;
  words?: RealtimeTranscriptWord[];
  /** Epoch ms at which this service received the utterance. Defaulted to `Date.now()` at ingest. */
  receivedAtMs?: number;
  /**
   * A5 — the CLIENT's own metadata in force over this utterance's audio (TASK-951), verbatim.
   *
   * HOPE declares nothing about its shape and interprets none of it: it is whatever the
   * integration declared with a `{ type: 'metadata' }` frame, sticky until the next declaration.
   * In the ArcaAI deployment it is `{ mic_id, speaker_label }` and it is the ONLY source of
   * per-microphone attribution, because that tenant's ASR agent has diarization off — so dropping
   * it here (which this service used to do at the socket) meant a two-microphone consultation
   * reached the note as one undifferentiated speaker.
   *
   * Absent for a session that never declared any, which is every pre-TASK-951 client.
   */
  metadata?: Record<string, unknown>;
  /**
   * TASK-1092 wave-6 lane B — the STT session this final came from: the key of the client's metadata
   * timeline (`stream-session-marks:<id>`) its `startTime`/`endTime` are measured against.
   */
  sttSessionId?: string;
  /**
   * TASK-1092 wave-6 lane B — the `speaker_label` the client declared over this final's audio, read from
   * that timeline by {@link LiveDocumentationService.resolveDeclaredSpeakers} (this service's STT
   * subscription carries no `metadata`: the gateway echoes it on the captions subscription only).
   */
  declaredSpeaker?: string;
  /**
   * TASK-1100 AC-5 — the {@link SpeakerRole} declared for this final at ingest: the frame's
   * `speakerRole` (a member session's) or `metadata.speaker_role` (PB-1). Judged before any label.
   */
  speakerRole?: SpeakerRole;
  /** TASK-1100 — the `speaker_role` declared over this final's audio, read from the timeline like {@link declaredSpeaker}. */
  declaredSpeakerRole?: SpeakerRole;
  /**
   * TASK-1100 L7b — set only on a final from a member of a capture group: the group, the member's
   * mic, the segment's wall-clock bounds (the frame's `wallStartMs`/`wallEndMs` when the gateway
   * stamped them, else the member tap's own epoch + the segment offset) and its raw level. Absent on
   * every ungrouped final, so that path is unchanged.
   */
  captureGroupId?: string;
  micId?: string;
  wallStartMs?: number;
  wallEndMs?: number;
  levelDbfs?: number;
}

/** TASK-1100 L7b — one member session of a capture group, as the start that bound it names it. */
export interface LiveCaptureMember {
  sessionId: string;
  micId?: string;
  speakerRole?: SpeakerRole;
}

/** TASK-1100 L7b — the capture group a start binds: N member STT sessions of one consultation. */
export interface LiveCaptureGroup {
  captureGroupId: string;
  members: LiveCaptureMember[];
}

/**
 * TASK-1100 L7b — one member's STT subscription. Each tap keeps its OWN epoch (the zero of that
 * member's segment clock, stamped at its attach), because members join at different moments.
 */
interface StreamTap {
  sessionId: string;
  micId?: string;
  speakerRole?: SpeakerRole;
  epochMs: number;
  subscription?: Subscription;
  /** The group this member's binding declares (from the start, or read from its binding meta). */
  captureGroupId?: string;
  /**
   * Wall-clock start of an utterance this mic has OPEN — a partial seen since its last final. While
   * it is open, a sibling's final that overlaps it is held: this mic may still finalize something
   * that sorts before it, or the same words (a cross-mic duplicate).
   */
  openSinceWallMs?: number;
  /**
   * TASK-1100 lane C — this member's clock marks (`stream-session-marks:<id>`), the map its session
   * echo's `wallClock` reads at EMIT time. Refreshed from Redis at attach and after every frame, so a
   * mark the gateway places DURING the session (the client's first one, a resume) anchors later turns.
   */
  clockMarks?: ClockMark[];
  /** A marks read is in flight; `marksReadAgain` asks for one more when it returns (single-flight). */
  marksReading?: boolean;
  marksReadAgain?: boolean;
  /** The last marks read failed (logged once until a read succeeds again). */
  marksReadFailed?: boolean;
}

/**
 * TASK-1100 L7b — the capture-group half of a live session: the member taps, and the finals held
 * until they can be appended in wall-clock order. `transcriptParts` stays append-only (the flush
 * cursor, the judge chunks and the delta windows all index into it), so ordering happens HERE,
 * before the append, never by re-sorting the buffer.
 */
interface LiveCaptureGroupState {
  captureGroupId: string;
  taps: Map<string, StreamTap>;
  held: Array<{ segment: LiveTranscriptSegment; heldAtMs: number; arrival: number }>;
  /** The last finals appended, kept to recognise a cross-mic duplicate that arrives after its twin. */
  released: Array<{ segment: LiveTranscriptSegment; arrival: number }>;
  arrivals: number;
  /** `consultation.transcript.crossMicDedup`, resolved once at bind (the descriptor default meanwhile). */
  dedup: CrossMicDedupPolicy;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

/** How many appended group finals are remembered for cross-mic de-duplication. */
const CAPTURE_GROUP_RELEASED_MEMORY = 32;

/**
 * One TEXT `/generate` call result for the bounded JSON auto-repair coordinator
 *. `structured` reflects whether `response_format:
 * json_schema` was actually sent (false for engines like Ollama that ignore it,
 * so a corrective retry is skipped); `latencyMs` is captured per-call so both the
 * original and the repair are recorded as ordered LLM_CALL trajectory steps.
 */
interface LiveSoapCall {
  text: string;
  stats: LiveSummaryStatsDto | null;
  structured: boolean;
  latencyMs: number;
}

/**
 * what a GRAPH-MODE flush produces, projected onto exactly the locals
 * the legacy path produces. Everything downstream is shared, so this projection
 * is the seam the trajectory-parity diff measures across.
 */
interface GraphFlushProjection {
  sections: LiveSummarySectionDto[];
  runningSummary: string;
  textFailed: boolean;
  textLatencyMs: number;
  textStats: LiveSummaryStatsDto | null;
  textRepaired: boolean;
  repairLatencyMs: number;
  repairStats: LiveSummaryStatsDto | null;
  entities: LiveSummaryEntityDto[];
  /** Lane N — the tenant instruction's IMPORTANT FINDINGS for this flush. Empty when the lane
   *  runs no `agent.important_findings` node, which is every lane authored before Lane N. */
  findings: LiveSummaryEntityDto[];
  vitals?: LiveSummaryVitalsDto;
  nlpRan: boolean;
  nlpFailed: boolean;
  nlpLatencyMs: number;
  /** TASK-939 — only the sections this turn CHANGED, each with the mode it must be written in. */
  turnWrites: TurnSectionWrite[];
  /** Contributions the turn contract refused (an unjustified rewrite). PHI-safe: keys and reasons. */
  turnRefusals: TurnRefusal[];
  /**
   * TASK-1001 (Phase 5) — sentences this turn proposed that the note already recorded, dropped by
   * the append guard. A COUNT, never the text: repetition is measured, never quoted.
   */
  turnDroppedSentences: number;
  /**
   * TASK-1001 (wave 2) — runs this turn wrote that ANOTHER section already carried, FLAGGED on the
   * write (`TurnSectionWrite.duplicates`) and never dropped. A count, never the text.
   */
  turnCrossSectionDuplicates: number;
  /**
   * TASK-1022 (D-GROUND) — sentences dropped from CURRENT-visit sections because only the reference
   * blocks supported them (`applyTurn`'s grounding guard). A count, never the text.
   */
  turnUngroundedSentences: number;
  /**
   * TASK-1092 NL — section writes this turn that carry Indic script (detection only: the text is never
   * translated or dropped — owner, 2026-10-22: "Do NOT filter any words"). A count, never the text.
   */
  turnScriptWrites: number;
  /** True when the generation could not be read as a turn and fell back to a whole-document rewrite. */
  turnDegraded: boolean;
  /**
   * A3 — the agent that ACTUALLY SERVED this turn's document node, when one was bound.
   *
   * Absent for a node with no `core.agent` binding, where the session's frozen snapshot is the
   * correct provenance and there is nothing to correct.
   */
  turnAgent?: LiveSummaryAgentDto;
  /** The raw run, for the trajectory and for the parity diff. */
  run: RealtimeRunResult;
}

/** Parameters to begin a per-consultation watcher session. */
export interface StartLiveDocumentationParams {
  consultationId: string;
  tenantId: string;
  userId?: string;
  /** STT streaming session id; when present the watcher subscribes to `stt:result:{sessionId}`. */
  sessionId?: string;
  /**
   * TASK-1100 L7b — a capture group: one subscription per member. Takes the place of `sessionId`
   * (which is then ignored). A re-bind keeps the members it names that are already attached,
   * supersedes a member replaced on the SAME mic and everything outside the group, and never a sibling.
   */
  captureGroup?: LiveCaptureGroup;
  /**
   * TASK-1100 L7b — the member session ids of a capture-group start (the lifecycle sends it only for
   * 2+ members, with `sessionId` = the first). One tap per id; each member's mic, role and group are
   * read from its binding meta record. Ignored when `captureGroup` is given; fewer than two ids →
   * the single `sessionId` path, unchanged.
   */
  sessionIds?: string[];
}

interface LiveSession {
  consultationId: string;
  tenantId: string;
  userId?: string;
  sessionId?: string;
  transcriptParts: string[];
  /**
   * TASK-1076 item a — `<sttSessionId>|<resultType>|<utteranceIndex>|<text>` of every final already
   * ingested, so a frame the STT stream REPLAYS (a reattach re-subscribes the same session) is folded
   * once. Only frames that carry an utterance index are keyed; created on first use.
   */
  ingestedFinalKeys?: Set<string>;
  /**
   * TASK-1076 — the selected NER row's entity hygiene (`_metadata.labelTaxonomy`: stoplist,
   * fillerWords, minChars …), resolved once per flush generation and reused by every entity /
   * finding pass of that flush.
   */
  entityHygiene?: { readonly generation: number; readonly value: Promise<EntityHygieneOptions>; settled?: EntityHygieneOptions };
  /**
   * The per-utterance metadata for `transcriptParts`, STRICTLY INDEX-ALIGNED with it.
   *
   * A parallel array rather than a richer `transcriptParts`, deliberately. That buffer is read by
   * the drain loop, the delta windowing, the flush cursor and the whole-transcript join, all of
   * which index into it; widening its element type would touch every one of those for no gain,
   * because none of them wants anything but the text. Alignment is the invariant instead, and it
   * holds because `ingestSegment` is the only writer and appends to both in the same breath.
   */
  transcriptSegments: LiveTranscriptSegment[];
  /**
   * Epoch ms that STT segment time `0` maps to — stamped when this service ATTACHES to the
   * result stream, which is the closest observable the gateway gives us to the start of capture.
   *
   * A modest claim, and the doc comment on `RealtimeAudioSync.epochMs` says so: it is not the
   * microphone's clock. It is still the only anchor that turns a producer-relative segment time
   * into something a caller can line up against the audio it sent, and it is checkable —
   * `epochMs + endTime * 1000` must never lead a segment's `receivedAtMs`.
   */
  sttStreamEpochMs?: number;
  /**
   * TASK-1100 — the tenant's `consultation.speakerRoles.displayLabels`, resolved once at attach. Absent
   * until resolved (and when unwired): the descriptor default (Doctor / Patient / Attendant / Speaker).
   */
  speakerRoleLabels?: SpeakerRoleDisplayLabels;
  /** F-28: true once a warn-threshold log has fired for `transcriptParts` (fire once, not per-append). */
  transcriptPartsWarned: boolean;
  /** F-28: true once a hard-cap-reached error log has fired for `transcriptParts` (fire once, not per-refusal). */
  transcriptPartsCapLogged: boolean;
  /**
   * Live-folded notes/labs/files, keyed by their `contextItemId` so a
   * soft-delete can drop the exact entry. Insertion order is
   * preserved, so the assembled notes block stays byte-identical to the prior
   * `string[]` representation on the add-only path.
   */
  contextNotes: { contextItemId: string; text: string; contextType?: string }[];
  /**
   * TASK-1059 C-0 — the transcript chunks sent to the context judge, append-only and covering
   * `transcriptParts[0, last.end)`. Boundaries are fixed when a part is appended (see
   * {@link LIVE_JUDGE_CHUNK_MIN_CHARS}), so a sealed chunk is the same item on every flush.
   */
  judgeChunks?: LiveJudgeChunk[];
  pendingSegments: number;
  segmentCounter: number;
  lastSegmentId?: string;
  timer?: ReturnType<typeof setTimeout>;
  lastPayload?: LiveSummaryEventDto;
  /**
   * TASK-939 R9 — the one-per-session attempt to resume the PERSISTED note.
   *
   * A promise rather than a boolean, and awaited by every flush, so the resume costs every
   * generation the same single microtask instead of handicapping the first one — see the call site.
   * Settles once; never rejects.
   */
  resumePromise?: Promise<void>;
  sttSubscription?: Subscription;
  /**
   * TASK-1100 L7b — present while the session streams a capture group: one tap per member. The
   * single-stream fields (`sttSubscription`) are then unused; `sessionId` / `sttStreamEpochMs` name the
   * group's first member, for the readers that know one stream only (graph audio, owner record).
   */
  captureGroup?: LiveCaptureGroupState;
  /** Cross-instance "stop" control-channel reader. */
  controlSubscription?: Subscription;
  /** Periodic fenced owner-lock renewal handle. */
  lockRenewalTimer?: ReturnType<typeof setInterval>;
  /** Periodic refresh of this instance's owner registration ({@link LiveDocumentationService.registerOwner}). */
  ownerHeartbeatTimer?: ReturnType<typeof setInterval>;
  /**
   * A session object built only to re-derive what a live session would have frozen (lane, note
   * shape, encounter) so a handoff can be rebuilt from durable state. Never in the session map,
   * never subscribed, never published from — and never stopped.
   */
  shadow?: boolean;
  /** Monotonic flush id; only the latest generation may publish. */
  generation: number;
  /**
   * TASK-891 B3 — true while a generation is running. The single-flight gate: a
   * non-forced flush requested while this is set coalesces instead of starting a
   * competing generation.
   */
  inFlight?: boolean;
  /**
   * TASK-1079 r12 lane L — epoch ms at which the running generation was claimed. Read only by
   * `runStop`, which reports a turn it supersedes (its age) instead of dropping it silently.
   */
  generationClaimedAt?: number;
  /** TASK-891 B3 — a flush was requested mid-generation; run one trailing re-run on completion. */
  coalescedFlush?: boolean;
  /**
   * TASK-1022 (D-FLUSH) — set by `runStop` first. From then on no flush may claim a generation: a
   * non-forced flush, a trailing coalesced re-run and every idle/throttle timer are refused.
   * TASK-1063 1a — the stop itself runs no generation any more (it closes on the last good note), so
   * the fence now means "no live TEXT call after stop" outright; only an explicit `flush({ force })`
   * caller bypasses it.
   */
  stopping?: boolean;
  /** Aborts the in-flight TEXT/NLP HTTP calls when a newer flush supersedes them. */
  abortController?: AbortController;
  /** How many `transcriptParts` have already been folded into `lastPayload` (incremental prompt cursor, P0-B). */
  flushedTranscriptCount: number;
  /** Epoch ms of the last TEXT-producing flush — drives the min-interval throttle (P0-A). */
  lastFlushAt: number;
  /** Pending trailing flush scheduled by the throttle. */
  throttleTimer?: ReturnType<typeof setTimeout>;
  /** Epoch ms of the last durable snapshot write — drives the durable-snapshot throttle (P1-C). */
  lastDurableAt: number;
  /** The single upserted PRE_SUMMARY snapshot row for this session (P1-C). */
  snapshotEntity?: ContextItemEntity;
  snapshotId?: string;
  /**
   * The consultation's encounter when this session first needed it — its snapshot row or its first
   * section write (`null` when it could not be read). An encounter cannot change while a session
   * records, so it is read once (`sessionEncounterSeq`).
   */
  snapshotEncounterSeq?: number | null;
  /** Observability counters (P2). */
  flushCount: number;
  staleDropCount: number;
  /** How many flushes truncated an oversized delta and carried the overflow forward (C5-04). */
  truncatedDeltaCount: number;
  /**
   * TASK-1000 OD-5 — the divisor currently applied to `liveDeltaMaxChars`.
   *
   * 1 in the normal case. Doubled (to a bounded maximum) each time a flush fails because the
   * model could not fit its answer in the output budget, and reset to 1 by the next flush that
   * succeeds. Without it a truncated flush is an infinite degrade loop: the cursor correctly does
   * NOT advance, so the next flush re-sends the same delta plus whatever arrived meanwhile — a
   * strictly larger input to a generation that already could not finish.
   *
   * Shrinking the INPUT is the lever that actually converges, because the turn document the model
   * has to emit is proportional to how much new material the delta carries.
   */
  deltaShrinkFactor: number;
  /** Epoch ms when the watcher session started — surfaced in the admin stats snapshot. */
  startedAt: number;
  /**
   * Stable, per-instance trajectory session id used as the
   * `sessionId` on every emitted step. Distinct across stop→restart of the same
   * consultation so the `(tenantId, sessionId, runId, seq)` composite-unique key
   * never collides (which would make `skipDuplicates` silently drop the restarted
   * session's steps). Set once at creation and NEVER reassigned when a later STT
   * stream attaches, so grouping stays stable for the session's whole lifetime.
   */
  trajectorySessionId: string;
  /** Monotonic trajectory-step sequence within this LIVE_DOC session. */
  trajectorySeq: number;
  /**
   * TASK-999 (D-2(c)) — the identities of the NER entities this session has already PERSISTED.
   *
   * Every flush republishes the previous flushes' entities, so without this the same mention is
   * written once per tick. The key is the entity's frozen TRANSCRIPT anchor plus its class and
   * text, never its note offsets (which move whenever the note is rewritten) — the rule and the
   * reasoning live in `shared/liveNamedEntity.ts`, which owns it.
   */
  persistedEntityKeys: Set<string>;
  /**
   * The session's FROZEN agent identity.
   *
   * `agentPromise` is kicked off (memoized) at `start()`; `agentSnapshot` caches
   * its value on first use. Every flush reads the CACHED snapshot, so the loop
   * adds ZERO blocking I/O per flush, and a mid-session template edit/approval
   * can never mutate a running consultation.
   */
  agentPromise?: Promise<FrozenLiveAgentSnapshot>;
  agentSnapshot?: FrozenLiveAgentSnapshot;
  /**
   * The session's FROZEN document template.
   *
   * Resolved once at `start()` and cached exactly like `agentSnapshot`, and for
   * the same reason: a tenant publishing a new template version mid-consultation
   * must not change the shape of the note already being produced. The pinned
   * `documentTemplateVersionId` travels with it so anything generated can be
   * stamped with the version it was constrained by.
   */
  templatePromise?: Promise<ResolvedDocumentTemplate>;
  templateSnapshot?: ResolvedDocumentTemplate;
  /**
   * task 13 — the SUBSTRATE GATE.
   *
   * `startRecording` used to call `start()` after only an ownership and status
   * check, so the hardcoded loop ran for every recording session regardless of
   * what the tenant had authored (the root cause). Resolved once
   * at `start()` with the same discipline as the agent and the template above;
   * `false` means this engine must stand down entirely.
   *
   * `false` no longer follows from the governing marker alone. See
   * {@link LiveDocumentationService.ensureSubstrateResolved} for the three-way contract.
   */
  substratePromise?: Promise<boolean>;
  substrateAllowed?: boolean;
  /**
   * does a TENANT-AUTHORED workflow govern this consultation?
   *
   * Frozen beside `substrateAllowed`, and deliberately NOT the same question. A governed
   * session in GRAPH mode keeps running (`substrateAllowed === true`) because it walks the
   * governing definition's realtime lane, which the durable interpreter skips. What it must
   * never do is fall back to the LEGACY flush, which would write a second, hardcoded document
   * beside the one the durable run owns — so `flush()` reads this flag to refuse that
   * fall-through.
   */
  governedByTenantWorkflow?: boolean;
  /**
   * the session's FROZEN realtime lane, and whether the graph
   * executor is enabled for this tenant. Frozen for the same reason the agent and
   * template are: a publish mid-consultation must not change the engine walking
   * the note already being produced.
   */
  lanePromise?: Promise<RealtimeLane | null>;
  laneSnapshot?: RealtimeLane | null;
  /**
   * TASK-1102 W4 (A8) — the tier of the assignment-cascade row the frozen lane came from; `null`
   * when the lane is the consultation's own selection or the platform lane (the `workflowTier`
   * marker then speaks alone). Read only when the row carries no marker (older consultations).
   */
  laneWorkflowTier?: WorkflowTier | null;
  /**
   * The transcript the CAPTURE node publishes for the flush currently in flight.
   *
   * Set immediately before the lane runs. It exists because the capture node is a
   * real producer of `transcript` (task 14) rather than a declaration nothing
   * keeps — the value it publishes is the live ASR stream this session ingested,
   * and downstream nodes reach it only through the declared port.
   */
  pendingGraphTranscript?: string;
  /**
   * The per-utterance metadata for `pendingGraphTranscript`, with offsets into THAT string.
   *
   * Not the session's whole segment list: the capture node publishes the DELTA on most turns, so
   * offsets taken against the session transcript would point past the end of what the node
   * actually emitted. Rebuilt each flush from the same index range the delta was, which is what
   * keeps `charStart`/`charEnd` resolvable in the string the consumer is holding.
   */
  pendingGraphSegments?: RealtimeTranscriptSegment[];
  /** The capture anchor published beside `pendingGraphSegments`. Rebuilt each flush from the session's own. */
  pendingGraphAudio?: RealtimeAudioSync;
  /**
   * TASK-932 §3.7 — the consultation's declared SOURCE language (`en`, `ml`, `ml-en` …), frozen at
   * `start()`. Published as `trigger.context.language`.
   *
   * TASK-1001 (owner decision 2026-09-23) — it NEVER decides the note's output language: that is
   * the tenant's policy fragment when selected, else {@link LiveSession.platformOutputLanguagePromise}.
   * `null` = undeclared.
   */
  summaryLanguage?: string | null;
  /**
   * TASK-1001 (owner decision 2026-09-23) — the resolved value of
   * `consultation.summary.outputLanguage`, the PLATFORM-DEFAULT language this session's note is
   * written in when the tenant's output-language policy fragment is not selected. Resolved once, on
   * the first flush, and frozen for the same reason `summaryLanguage` is: the note being produced
   * must not change language halfway through because a setting was edited. A promise, memoized, so
   * two racing first flushes share one read (the `clientContextPromise` discipline).
   */
  platformOutputLanguagePromise?: Promise<string>;
  /**
   * TASK-1181 (OD-3) — a note turn TEXT's output-language guard answered `unresolved` for: its
   * additions are merged into the running note, so the snapshot carries them from then on. Sticky:
   * every later snapshot write marks the row WARNED (never downgrading a stronger marker); the
   * marker is idempotent, so the row is written once.
   */
  outputLanguageUnresolved?: boolean;
  /**
   * TASK-932 — the consultation's VISIT TYPE key (`new-visit` / `revisit`), frozen at `start()`.
   *
   * It is what the seeded consultation graph's `core.condition` branches on
   * (`trigger.context.visit_type`), and it is derived exactly as
   * `ConsultationWorkflowDispatchService.visitTypeSelectorTags` derives it — from the
   * consultation's own parent link — so the workflow that was ASSIGNED and the branch that is
   * TAKEN cannot disagree about which visit this is.
   *
   * `undefined` = the gateway could not determine one (no consultation repository, or the read
   * failed). The guard expressions then error and the condition takes `else`, which is the
   * seeded graph's own new-visit branch — observable in `RealtimeRunResult.branchEvaluations`
   * rather than silently indistinguishable from a real `new-visit`.
   */
  visitType?: string;
  /**
   * TASK-943 — the consultation's department, frozen off the SAME row read that freezes
   * `summaryLanguage` and `visitType`, so the agent's `current_department` variable costs no extra
   * I/O. `departmentName` is the resolved name, cached after the first lookup.
   */
  departmentId?: string | null;
  departmentName?: string | null;
  /**
   * TASK-951 D-7 — the CLIENT-supplied clinical inputs (`vitals`, `previous_case_notes`) this
   * consultation was opened with, resolved at most once per session.
   *
   * A promise rather than a value, and memoized, so two flushes racing the first resolution share
   * one read instead of issuing two — the same discipline `agentPromise` / `templatePromise` /
   * `lanePromise` use, and for the stronger reason that this read DECRYPTS. Settles once; never
   * rejects: a history that cannot be read must degrade to "no prior visits", never to no note.
   */
  clientContextPromise?: Promise<LiveClientContext>;
  clientContext?: LiveClientContext;
  /**
   * TASK-1020 — the same-day prequel (the patient's EARLIER visits today) and the client's lab
   * results, resolved ONCE at session start off the SAME consultation row `ensureSubstrateResolved`
   * reads, so the substrate read stays one `findById` per session. Never rejects. Absent on a session
   * that never went through start: the lane then publishes "no prequel" rather than inventing one.
   */
  carryContextPromise?: Promise<LiveCarryContext>;
  /**
   * TASK-1181 OD-13/OD-16 — the clinician's two DNA TEXTS for the realtime lane, resolved ONCE at
   * session start through the same chain and gates as the durable handoff (`resolveHandoffDnaContext`).
   * Memoised so racing flushes share one read (it decrypts). Never rejects: a failure settles to `''`.
   */
  dnaTextsPromise?: Promise<RealtimeDnaTexts>;
  /**
   * TASK-1181 OD-17 — the governed `consultation.realtime.dnaLoadCapMs` for this session's tenant,
   * resolved ONCE at session start beside {@link dnaTextsPromise}. Never rejects: the default on any failure.
   */
  dnaLoadCapMsPromise?: Promise<number>;
  /**
   * TASK-932 R-16a — the live lane's LAST SUCCESSFUL output per node id, accumulated across
   * flushes and handed to the durable interpreter at `stop()`.
   *
   * Per NODE and last-write-wins, not per flush: a flush in which NER degraded must not erase
   * the entities the previous one produced, because what the finalizer needs is "the best the
   * live lane got to", not "whatever the final flush happened to return".
   *
   * The shape is the realtime executor's own `RealtimeRunResult.outputs`, unaltered, which is
   * what lets the interpreter resolve it through the same declared socket table it uses for a
   * node it ran itself (`_resolve_bound_inputs`).
   */
  liveNodeOutputs?: Record<string, Record<string, unknown>>;
  /**
   * TASK-932 D-9 — the WARM START, kicked off at `start()` and never awaited by a flush.
   *
   * Held on the session only so a `stop()` racing it can be reasoned about and a test can await
   * it: nothing downstream depends on its value. The pre-summary it produces is read from the
   * database (`resolveWarmStartPreSummary`) and from the live feed, not from here.
   */
  onStartPromise?: Promise<void>;
  /**
   * TASK-1050 W2g — the guardrail half of the flush in flight: the `region_items` its TEXT calls carry
   * and what TEXT said about them (the notices, and a stop). Built per generation, after the
   * staleness check, so a superseded flush can never write into the newer one's turn.
   */
  guardrailTurn?: LiveGuardrailTurn;
  /** TASK-1050 W2g — dedupe keys of the notices this process already relayed (Redis holds the cross-instance half). */
  relayedNoticeKeys?: Set<string>;
  /** TASK-1050 W2g — PHI-free records of the notices relayed this session, for the snapshot's `_metadata.guardrailNotices`. */
  guardrailNoticeLog?: LiveNoticeRecord[];
}

/** TASK-1050 W2g — one flush's guardrail turn (see {@link LiveSession.guardrailTurn}). */
interface LiveGuardrailTurn {
  /**
   * Region key → the context items behind it, at the version sent. A PROMISE, started at the claim and
   * awaited only inside `postLiveText`: the claim-to-TEXT path must gain no await point of its own, or
   * a superseded generation is dropped before its call and the order generations reach TEXT changes
   * (round 4 gate fix). Never rejects.
   */
  regionItems: Promise<Record<string, GuardrailEvaluationItemRef[]>>;
  /** Every notice TEXT returned on this flush's calls (200 bodies and stop bodies), in arrival order. */
  notices: GuardrailNotice[];
  /**
   * TASK-1050 finding D — the notices of the calls whose OUTPUT becomes the note (the flush's note call),
   * never a side call's (grammar, findings). A snapshot item first created
   * by this flush is marked from them: it did not exist to be named in `response_items`.
   */
  outputNotices?: GuardrailNotice[];
  /** The first guardrail STOP a call of this flush met (422 block / 503 redaction hold), or null. */
  stop: LiveGuardrailStop | null;
  /**
   * TASK-1059 C-0 — set when the context judge refused this flush's context (`guardrail_blocked`) or
   * could not judge it (`GUARDRAIL_UNAVAILABLE`, fail closed). The flush's document generation throws
   * it instead of calling TEXT, so both engines degrade the node through their existing paths.
   */
  contextBlock?: Error;
}

/** TASK-1050 W2g — the bounded per-session record of relayed notices kept on the snapshot. */
const LIVE_NOTICE_LOG_MAX = 100;

/** TASK-1050 W2g — how long the cross-instance notice dedupe set outlives its last write (a long visit). */
const LIVE_NOTICE_DEDUPE_TTL_SEC = 86_400;

/**
 * LiveDocumentationService — net-new realtime watcher (Clinical Workflow Playground).
 *
 * Per-consultation, transient (Redis only — no Prisma models). Consumes live
 * STT final segments (from `stt:result:{sessionId}`) plus context-add events,
 * debounces (~3 final segments OR ~5s idle), calls the existing TEXT client for
 * a running summary and the NLP client (`/api/v1/classify/tokens`) for medical
 * entities, then publishes a {@link LiveSummaryEventDto} to the Redis pub/sub
 * channel `consultation:live-summary:{consultationId}`. The SSE endpoint relays
 * that channel verbatim. Optionally persists the last snapshot as a PRE_SUMMARY
 * context item on stop.
 */
/**
 * TASK-932 R-16a — the consultation lifecycle states from which the live lane can STILL hand
 * something off. Everything else means capture is over, whether or not a handoff record exists.
 * `PAUSED` is live: capture can resume.
 *
 * `STOPPED` is deliberately NOT here. It means "capture stopped", so nothing further is coming —
 * and treating it as live would park a durable run for two hours whenever a stop was routed to an
 * instance that owned no session and therefore wrote no record.
 */
const LIVE_CAPTURE_STATUSES: ReadonlySet<string> = new Set(['OPEN', 'RECORDING', 'PAUSED']);

/**
 * The note-plan refusals that end the note path for this consultation: the inputs cannot fit the
 * model's declared window, or the model declares none. Anything else the composer refuses is
 * treated as "not ready yet" (the durable lane reads the handoff again).
 */
const NOTE_PLAN_FAIL_CLOSED_CODES: ReadonlySet<string> = new Set([
  NOTE_INPUT_EXCEEDS_CONTEXT,
  'NOTE_MODEL_CONTEXT_UNDECLARED',
  // TASK-1092 D1 — the guardrail judge unavailable for longer than the governed bound.
  SAFETY_CHECK_UNAVAILABLE,
]);
/** TASK-1079 r14 — a governed section regenerate's target the note cannot serve (unknown section, no note). */
const SECTION_REQUEST_REFUSALS: ReadonlySet<string> = new Set(['NOTE_SECTION_UNKNOWN', 'NOTE_SECTION_REGEN_NO_DRAFT']);

/**
 * The DEFAULT of how long a live-handoff read waits for an in-flight note-plan composition before
 * answering `ended: false` (`pendingReason: NOTE_PLAN_COMPOSING`). The governing value is the
 * platform setting `consultation.realtime.handoff.notePlanWaitMs` (bounded 5–60 s; the harness read
 * and activity timeouts are sized on the upper bound). Composition waits for each encounter's fact
 * ledger, so an unbounded read held the request past the harness client's timeout; past the bound
 * the composition keeps running and remembers its plan on the record, which the next poll reads.
 */
export const LIVE_HANDOFF_NOTE_PLAN_WAIT_MS = CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_DEFAULT;

/** The declared `pendingReason` of a handoff that has ended but whose note plan is still composing. */
export const LIVE_HANDOFF_PENDING_NOTE_PLAN = 'NOTE_PLAN_COMPOSING';

/**
 * The handoff record plus what {@link LiveDocumentationService.readLiveHandoff} learned composing it,
 * and the consultation's segment head it was composed for (`notePlanSegmentHead`).
 */
type LiveHandoffRecordWithPlan = LiveHandoffRecord & {
  notePlanRef?: NotePlanRef;
  notePlanError?: string;
  notePlanSegmentHead?: number;
  /** TASK-1075 — the durable run the plan was composed for; another run composes its own. */
  notePlanRunId?: string;
};

/**
 * A remembered plan outcome is reused only while the consultation holds no newer speech: the record
 * outlives its recording (2h), so after a later encounter it would hand the superseding run a plan
 * of the earlier transcript.
 */
/**
 * Whether a capture-is-over read must rebuild the handoff from durable state: only for a
 * consultation that captured a transcript (one that never recorded keeps the honest empty), and only
 * when there is no record, or the record names an EARLIER encounter than the consultation's current
 * one (the record is keyed by consultation and outlives its recording).
 */
function handoffNeedsRebuild(record: LiveHandoffRecord | null, consultation: ConsultationEntity): boolean {
  const head = consultation.segmentSeqHead;
  if (typeof head !== 'number' || head <= 0) return false;
  if (!record) return true;
  const current = consultation.currentEncounterSeq;
  return typeof record.encounterSeq === 'number' && typeof current === 'number' && record.encounterSeq < current;
}

/**
 * TASK-1075 — and only for the run it was composed for: a regenerate supersedes the run over the
 * SAME transcript (same head), and reusing the first run's plan replayed its calls' idempotency keys
 * (`note-plan:{planId}:{callId}`), so Text answered from its cache and the note never changed. A read
 * that names no run keeps the head-only rule.
 */
function rememberedPlanIsCurrent(record: LiveHandoffRecordWithPlan, consultation: ConsultationEntity | null, runId?: string): boolean {
  if (!record.notePlanRef && !record.notePlanError) return false;
  if (runId && record.notePlanRunId !== runId) return false;
  const head = consultation?.segmentSeqHead;
  return typeof head !== 'number' || record.notePlanSegmentHead === head;
}

/** A live NOTE output — the summary node's `{ text, sections, … }`; the only kind a plan replaces. */
function isNoteOutput(output: unknown): output is Record<string, unknown> {
  return typeof output === 'object' && output !== null && (output as Record<string, unknown>).sections != null;
}

/** The named code an HTTP refusal carries in its body (`{ code }`), or `null`. */
function refusalCode(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  const code = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).code : undefined;
  return typeof code === 'string' ? code : null;
}

/**
 * TASK-1022 — the section titles of the template a live session FROZE, in checklist order,
 * trimmed, blank titles dropped. `[]` when the session froze none.
 */
function frozenDocumentHeadings(template: ResolvedDocumentTemplate | undefined): string[] {
  const checklist = template?.compiled?.checklist ?? [];
  return checklist.map((entry) => (typeof entry?.title === 'string' ? entry.title.trim() : '')).filter((title) => title.length > 0);
}

/**
 * TASK-1022 — the handoff `context` keys the finalizer prompt binds: `document_headings` (a numbered
 * plain-text list, `1. New Complaints\n2. …`) and `document_heading_list` (the same titles). ABSENT,
 * never `''` / `[]`, when there are none, so the prompt's own `default("")` applies.
 */
function documentHeadingsContext(headings: readonly string[] | undefined): Record<string, unknown> {
  const list = (headings ?? []).filter((title) => typeof title === 'string' && title.trim().length > 0).map((title) => title.trim());
  if (list.length === 0) return {};
  return { document_headings: list.map((title, index) => `${index + 1}. ${title}`).join('\n'), document_heading_list: list };
}

/**
 * TASK-1022 OD-1 (b) — the owner's LITERAL body for a template heading nothing was said under.
 * Same string as the harness `_NOT_DISCUSSED_MARKER` (`apps/harness/.../interpreter/nodes/core.py`).
 */
const NOT_DISCUSSED_MARKER = 'Not discussed';

/**
 * TASK-1022 — a `sections`-carrying live output rendered as headed Markdown, or `null` when it
 * carries no usable sections (the caller then keeps the flat `text`).
 *
 * The SAME rules as the harness `_headed_note` (`nodes/core.py`), so the durable finalizer reads
 * one rendering whichever side produced it: `## <title>\n<content>` per section in list (template)
 * order; the literal marker under an empty heading; a single `Running Summary` / untitled section
 * (the parser fallback, an UNKNOWN partition) as its bare body; `null` when no section has a title
 * or none has a body — a note made only of markers would hide a live lane that produced nothing.
 */
function renderHeadedNoteText(output: Record<string, unknown>): string | null {
  const raw = output.sections;
  const entries = (Array.isArray(raw) ? raw : raw == null ? [] : [raw]).filter(
    (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  );
  if (entries.length === 0) return null;
  const parts = entries.map((entry) => [String(entry.title || '').trim(), String(entry.content || '').trim()] as const);
  if (parts.length === 1 && (parts[0][0] === '' || parts[0][0] === RUNNING_SUMMARY_TITLE)) return parts[0][1] || null;
  if (!parts.some(([title]) => title) || !parts.some(([, body]) => body)) return null;
  const rendered: string[] = [];
  for (const [title, body] of parts) {
    if (title) rendered.push(`## ${title}\n${body || NOT_DISCUSSED_MARKER}`);
    else if (body) rendered.push(body);
  }
  return rendered.join('\n\n');
}

/**
 * TASK-1022 — the handoff COPY of the live outputs: every summary output (one carrying `sections`)
 * gets the headed rendering as its `text`; everything else is passed through unchanged.
 *
 * Why `text`: the durable finalizer binds a summary node's `out` socket, which the `core.agent`
 * registry declares as `text` — so `text` is the only field it ever sees, and changing the socket
 * would be a workflow-vocabulary change. `n_finalize` is the only consumer of a live summary
 * node's handoff output (seeded graphs `28-*` / `29-*`). New objects only: the session's own
 * outputs are never mutated, because their `text` is the live lane's NER offset base.
 */
function headedHandoffOutputs(outputs: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(outputs).map(([nodeId, output]) => {
      const headed = output && typeof output === 'object' ? renderHeadedNoteText(output) : null;
      return [nodeId, headed === null ? output : { ...output, text: headed }];
    }),
  );
}

/** The effective `agentic.context.*` knobs for one resolution. */
export interface AgenticContextKnobs {
  liveDeltaMaxChars: number;
  segmentThreshold: number;
  idleMs: number;
  /** TASK-939 R7 — minimum ms between TEXT calls for one session (was a constructor env freeze). */
  minIntervalMs: number;
  transcriptMode: AgenticTranscriptMode;
  tokenBudgetPerRun: number;
  /** Per-call prompt budget (estimated tokens) for every live flush; 0 = unbounded. */
  realtimePromptMaxTokens: number;
}

/**
 * TASK-940 — the effective `consultation.realtime.*` budgets for one resolution.
 *
 * These seven were constructor-frozen `LIVE_DOC_*` env reads. They are refreshed
 * per flush by {@link LiveDocumentationService.resolveRealtimeBudgets}, the same
 * shape `AgenticContextKnobs` uses, so a registry write governs the next flush
 * with no redeploy. `heartbeatMs` is the one whose consumer is a SUBSCRIPTION
 * rather than a flush — see its descriptor for the granularity that follows.
 */
/** TASK-1181 OD-14/OD-15 — the realtime lane's DNA texts: the two strings, never the rule objects. */
interface RealtimeDnaTexts {
  readonly dna_style_text: string;
  readonly dna_redaction_rules_text: string;
}

/** TASK-1181 OD-14 — the absence value of both DNA texts, on both lanes. */
const EMPTY_DNA_TEXTS: RealtimeDnaTexts = Object.freeze({ dna_style_text: '', dna_redaction_rules_text: '' });

export interface RealtimeBudgets {
  heartbeatMs: number;
  durableSnapshotMs: number;
  statsTtlSec: number;
  textMaxTokens: number;
  groundednessTimeoutMs: number;
  groundednessMaxRetries: number;
  groundednessRetryBackoffMs: number;
}

/**
 * TASK-943 — render the session's extracted vitals as the one-line text the prompt's
 * `{{formatted_vitals}}` expects, or `undefined` when there is nothing to report.
 *
 * `undefined` rather than an empty string on purpose: the caller then falls through to the DECLARED
 * absence value (`Not available`) instead of handing the model a blank where a reading belongs. The
 * inverse matters more — claiming `Not available` while the session HOLDS readings is a falsehood,
 * not a default, which is why this exists at all rather than always using the default.
 *
 * Blood pressure is emitted as the `systolic/diastolic` pair clinicians read it as, and only when
 * BOTH halves are present: a lone systolic is not a blood pressure.
 */
function formatVitalsForPrompt(vitals?: LiveSummaryVitalsDto): string | undefined {
  if (!vitals) return undefined;
  const parts: string[] = [];
  if (vitals.systolic != null && vitals.diastolic != null) parts.push(`BP ${vitals.systolic}/${vitals.diastolic} mmHg`);
  if (vitals.heartRate != null) parts.push(`HR ${vitals.heartRate} bpm`);
  if (vitals.spo2 != null) parts.push(`SpO2 ${vitals.spo2}%`);
  if (vitals.temperatureC != null) parts.push(`Temp ${vitals.temperatureC}\u00b0C`);
  if (vitals.weightKg != null) parts.push(`Weight ${vitals.weightKg} kg`);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/**
 * The client-supplied prompt inputs this session resolved from its consultation's context items,
 * resolved ONCE per session.
 *
 * Both halves are written at `open` and never change for the life of the consultation, so this is
 * frozen exactly as `summaryLanguage` / `visitType` / `departmentId` are — a flush every few
 * seconds must not re-read and re-decrypt two rows that cannot have moved.
 *
 * The kind keys, the two payload shapes, the two renderers and the read itself all live in
 * `consultation/context/client-clinical-context.ts` now. They were private to this file, which is
 * why every OTHER prompt the platform composes — the warm-start pre-summary, the authoritative
 * summary, the harness handoff, both job processors, the chain summary — rendered `Not available`
 * and `''` for a consultation whose clinic had measured and sent the readings. This lane is now
 * one CONSUMER of that module, not its owner.
 */
type LiveClientContext = ClientClinicalContext;

/** TASK-1020 — what the live lane carries into a return visit beside the client's own context. */
interface LiveCarryContext {
  sameDayPrequel: SameDayPrequel;
  testResults: string;
}

const NO_CARRY_CONTEXT: LiveCarryContext = Object.freeze({
  sameDayPrequel: Object.freeze({ summary: '', hasSameDayPrequel: false }),
  testResults: '',
});

/** Read a numeric env override, treating unset/blank/non-numeric as "no override". */
function readNumericEnv(configService: ConfigService, key: string): number | undefined {
  const raw = configService.get(key);
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * An explicitly-pinned boolean env override, or undefined when the deployment
 * does not set one. Distinguishing "unset" from "set to false" is what lets a
 * fixture that pinned a flag keep meaning what it said once the real answer
 * moved to the settings cascade.
 */
function readBooleanEnv(configService: ConfigService, key: string): boolean | undefined {
  const raw = configService.get(key);
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  return String(raw) === 'true';
}

function toTranscriptMode(raw: unknown): AgenticTranscriptMode {
  return String(raw) === 'windowed' ? 'windowed' : 'whole';
}

/**
 * A registry-STORED numeric value, or undefined when the facade fell through to
 * the code default (so the caller's env fallback can win) or when the stored value
 * is unusable. A wrong-typed stored value must never become NaN on the hot path.
 */
function storedNumber(result: { value: unknown; sourceScope: string }): number | undefined {
  if (result.sourceScope === 'code-default') return undefined;
  const parsed = Number(result.value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * TASK-891 B5 — the PHI-safe reason a flush produced no note, or `undefined` when nothing
 * degraded.
 *
 * The SUMMARY node's reason wins over any other node's: it is the one that decides whether
 * there is a document at all, and reporting an entity-extraction failure as the reason the
 * case note is blank would send a reader after the wrong service. (In the traced session
 * both degraded at once — TEXT on a 20 s timeout, NLP on `ECONNREFUSED` — and only the
 * first explains the empty note.)
 *
 * TASK-893 — WHICH node is the summary one is answered by its CAPABILITY, never by a type
 * string: every realtime node is a `core.agent` now, so matching on the type would pick the
 * transcription node's reason as often as the summary node's.
 *
 * TASK-946 D6 — and the answer is now a CODE from the closed vocabulary in `degrade-codes.ts`.
 * It used to be `${status}: ${reason}`, and `reason` on a TEXT failure is the transport's own
 * message, so the clinician's `section.patch` envelope carried
 * `degraded: Request failed with status code 502` — the HTTP client's words, on the field whose
 * whole job is to say what happened to the note. A node whose reason is ALREADY a code (every
 * skip, every stale, every budget) keeps that code, which is more specific than any
 * classification of it.
 */
function realtimeDegradeReason(run: RealtimeRunResult, lane: RealtimeLane): string | undefined {
  if (run.events.length === 0) return undefined;
  const capabilities = realtimeCapabilityIndex(lane);
  const event = run.events.find((e) => capabilities.get(e.nodeId) === 'generateDocument') ?? run.events[0];
  // The STATUS is the more reliable signal for a timeout: the executor reports it as `timed-out`
  // whatever the underlying call said.
  return event.status === 'timed-out' ? 'timeout' : degradeCode(event.reason, LIVE_DEGRADE_FALLBACK);
}

/**
 * Node id → the capability that node is expected to run, derived from the lane's authored config.
 *
 * The outcome's OWN `capability` is what actually ran and wins wherever it is present — but it is
 * present only on `succeeded`, and every consumer below has to attribute the failures too.
 */
function realtimeCapabilityIndex(lane: RealtimeLane): Map<string, RealtimeCapabilityKey | undefined> {
  const index = new Map<string, RealtimeCapabilityKey | undefined>();
  for (const stage of lane.stages) {
    for (const node of stage.nodes) index.set(node.nodeId, realtimeCapabilityOf(node.type, node.config));
  }
  return index;
}

function storedMode(result: { value: unknown; sourceScope: string }): AgenticTranscriptMode | undefined {
  if (result.sourceScope === 'code-default') return undefined;
  return result.value === 'windowed' || result.value === 'whole' ? result.value : undefined;
}

/** TEXT's 503 `CONCURRENCY_LIMIT` refusal (`{ detail, error_code }`): its provider queue was full for this request. */
function isTextConcurrencyLimit(error: unknown): boolean {
  const response = (error as { response?: { status?: unknown; data?: unknown } } | null)?.response;
  if (!response || response.status !== 503) return false;
  const data = response.data as { error_code?: unknown } | null | undefined;
  return typeof data === 'object' && data !== null && data.error_code === 'CONCURRENCY_LIMIT';
}

/** Wait `ms`, returning early if `signal` aborts (the caller re-checks `signal.aborted`). */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

@Injectable()
export class LiveDocumentationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LiveDocumentationService.name);
  private readonly sessions = new Map<string, LiveSession>();

  private readonly CHANNEL_PREFIX = 'consultation:live-summary:';
  private readonly SNAPSHOT_TTL = 3600; // 1h — transient last-snapshot for SSE late-join
  private readonly LOCK_TTL = 3600; // 1h — single-owner lock auto-expires if an instance dies (P1-A)
  /**
   * Fencing token identifying this owner. A random suffix keeps it distinct even
   * for two instances constructed in the same process/millisecond (same pid +
   * `Date.now()`), so the compare-and-set acquire and fenced release/renew can
   * never confuse two owners.
   */
  private readonly instanceId = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  /** Renew the owner lock at half its TTL so a live session never lets it lapse (C5-06). */
  private readonly lockRenewalMs = Math.floor((this.LOCK_TTL * 1000) / 2);

  /**
   * TASK-932 R-16a — the LIVE HANDOFF record, `+ consultationId` → JSON {@link LiveHandoffRecord}.
   *
   * Redis rather than a column: this is TRANSIENT handoff state consumed seconds after it is
   * written (the interpreter polls on a 15s interval), it is the same class of state as the
   * session snapshot and the agent freeze this service already mirrors here, and it carries the
   * clinical note — which the `WorkflowRun` read model has no encrypted column for and must not
   * be given a plaintext one.
   */
  private readonly HANDOFF_PREFIX = 'live-doc:handoff:';
  /** Matches the interpreter's own `_LIVE_HANDOFF_MAX_WAIT`: past it, nothing is still asking. */
  private readonly HANDOFF_TTL = 7200; // 2h
  /**
   * One note-plan composition in flight per consultation on this instance: the durable lane's
   * read times out before a composition that waits for fact ledgers, and its next read must join
   * that composition rather than start another.
   */
  private readonly notePlanCompositions = new Map<string, Promise<LiveHandoffRecordWithPlan>>();
  /**
   * `+ consultationId:encounterSeq:segmentHead` → the instance composing that transcript's note
   * plan. With several gateway instances each one's handoff read would compose (and record) a plan
   * of its own for the same encounter; the claim makes the composition single-flight ACROSS
   * instances — the others wait for the claimant's plan on the shared handoff record. The TTL bounds
   * a claimant whose process died mid-composition: past it, a waiter composes.
   */
  private readonly NOTE_PLAN_CLAIM_PREFIX = 'live-doc:note-plan-claim:';
  private readonly NOTE_PLAN_CLAIM_TTL = 300; // 5 min — past any observed composition (≈ 60 s)
  /** How often a waiting instance re-reads the shared handoff record for the claimant's plan. */
  private NOTE_PLAN_CLAIM_POLL_MS = 500;
  /**
   * `+ consultationId`: the handoff is still being produced by a stop that is draining
   * in the background, so a DRAINING consultation without a record is "not yet", not "nothing".
   * The TTL bounds a drain whose process died: past it, the read reports the honest empty.
   */
  private readonly HANDOFF_PENDING_PREFIX = 'live-doc:handoff-pending:';
  private readonly HANDOFF_PENDING_TTL = 600; // 10 min — far past any observed drain (35 s)
  /**
   * TASK-1059 RC-7 — how long `stop()` waits, measured from the stop's START (the drain counts), for
   * the session's `onStart` nodes (the warm-start pre-summary) to settle before it publishes `closed`.
   * A bound, not a budget: a warm start that settled already costs nothing, and one that hangs can
   * delay the terminal marker by at most this much. Not `readonly` only so a test can shorten it.
   */
  private ON_START_SETTLE_MS = 20_000; // TASK-1059 orchestrator: 120 s delayed finalize past the broker's 180 s note budget; ALaaS also reads a late pre-summary on terminal

  /**
   * How long `stop()` waits for NER over the unflushed transcript tail before closing without it.
   * Short on purpose: the pass is an enrichment of the closing snapshot, never a reason for the
   * stop to be slow. Not `readonly` only so a test can shorten it.
   *
   * TASK-1079 r11-n — 10 s, not 3 s. The NLP service loads its token-classifier LAZILY, on the first
   * `/classify/tokens` call after it starts; a consultation whose live NER never ran (a held or
   * paused live summary) makes the stop's tail pass that first call, and the cold load took 4.5 s
   * (round 11: `nlp.log` `Initializing TokenClassifier` at 07:19:03 → `/classify/tokens` 200 in
   * 4543 ms with 13 entities, while the gateway had given up at 3000 ms). Still far below the
   * warm-start settle bound ({@link ON_START_SETTLE_MS}) the same stop may already wait for.
   *
   * TASK-1079 r17 (D10) — this field is now only the FALLBACK. The budget is the governed setting
   * `consultation.realtime.stopNerTimeoutMs` ({@link resolveStopNerTimeoutMs}); an unwired settings
   * graph, an absent row or a failing read answers this value.
   */
  private STOP_NER_TIMEOUT_MS = CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_DEFAULT;

  /** The one running stop per consultation; a second stop joins it. */
  private readonly stopsInFlight = new Map<string, Promise<LiveSummaryEventDto | null>>();

  /**
   * The owner REGISTRY: `+ consultationId` → JSON {@link LiveSessionOwnerRecord}. A live session is
   * in-memory on ONE gateway instance; once the gateway runs more than one replica, a Stop, the
   * durable run's handoff read or a "generate now" retry can land on another. The registry says
   * which instance to ask. Short-lived and refreshed by a heartbeat while the session lives, so a
   * pod that died stops being named within {@link OWNER_TTL} — unlike the 1 h owner LOCK, which
   * exists to keep a second watcher out and must not lapse during a quiet stretch.
   */
  private readonly OWNER_PREFIX = 'live-session:owner:';
  private readonly OWNER_TTL = 30; // seconds
  private readonly ownerHeartbeatMs = 10_000;
  /** Reply channel prefix for a forwarded stop (`+ requestId`). */
  private readonly OWNER_REPLY_PREFIX = 'live-session:reply:';
  /**
   * How long a non-owner waits for the owner to finish a forwarded stop. It covers the owner's whole
   * stop — the tail NER pass ({@link STOP_NER_TIMEOUT_MS}) and the warm-start settle bound
   * ({@link ON_START_SETTLE_MS}) included — so it only expires when the owner is really gone. It
   * runs off the request path (the Stop answers first). Not `readonly` only so a test can shorten it.
   */
  private FORWARD_STOP_TIMEOUT_MS = 45_000;
  /** How long a non-owner waits for the owner to re-bind a forwarded start (a local re-bind; no I/O). Not `readonly` for tests. */
  private FORWARD_START_TIMEOUT_MS = 5_000;
  /**
   * A lock with NO registration may belong to an owner that won the lock a moment ago and has not
   * registered yet (two starts racing); it registers right after the acquire. Wait this long before
   * reading an unregistered lock as an owner that is gone. Not `readonly` for tests.
   */
  private OWNER_REGISTRATION_GRACE_MS = 1_000;
  /** One durable handoff rebuild per consultation on this instance; a concurrent read joins it. */
  private readonly handoffRebuilds = new Map<string, Promise<LiveHandoffRecord | null>>();

  // Admin live console: cross-instance per-session stats in Redis.
  private readonly STATS_PREFIX = 'live-doc:stats:'; // + consultationId → JSON LiveDocSessionStatsResponse
  private readonly ACTIVE_SET_PREFIX = 'live-doc:active:'; // + tenantId → Set<consultationId>
  // Runtime kill-switch override (read at start, toggled by the admin console).
  private readonly CONFIG_ENABLED_KEY = 'live-doc:config:enabled'; // JSON { enabled, updatedAt, updatedBy, reason }
  private readonly CONFIG_CONTROL_CHANNEL = 'live-doc:config:control'; // cross-instance toggle fan-out

  /**
   * In-memory mirror of the Redis kill-switch override. `null` =
   * no override → the env default (`this.enabled`) applies. Kept fresh via a
   * boot read + a pub/sub subscription so `start()` (sync hot path) can resolve
   * the effective flag without a per-call Redis round-trip.
   */
  private engineEnabledOverride: boolean | null = null;
  private engineConfigUpdatedAt: string | null = null;
  private engineConfigUpdatedBy: string | null = null;
  private configSubscription?: Subscription;

  private readonly nlpServiceUrl: string;
  private readonly textServiceUrl: string;
  private readonly guardrailServiceUrl: string;
  // `agentic.context.*` env FALLBACKS. These are no longer the
  // effective values: the authority is the settings registry, resolved per call
  // through `resolveAgenticContext`'s `EffectiveSettingsService`.
  //
  // These six used to be read from `env ?? AGENTIC_CONTEXT_DEFAULTS` in the
  // constructor and frozen there — so a super admin's registry write moved what
  // `GET /admin/settings/registry` reported and moved NOTHING in the running loop,
  // and even the env value needed a redeploy. `undefined` here means "no env
  // override", which lets a stored value or the code default win.
  private readonly envSegmentThreshold?: number;
  private readonly envDebounceMs?: number;
  private readonly envLiveDeltaMaxChars?: number;
  private readonly envTranscriptMode?: AgenticTranscriptMode;
  private readonly envTokenBudgetPerRun?: number;
  /**
   * Most recently resolved knobs, refreshed by every `resolveAgenticContext` call.
   *
   * The flush path resolves fresh; the two SYNCHRONOUS consumers (`ingestSegment`'s
   * threshold check and `scheduleFlush`'s debounce) read this snapshot, because
   * they cannot await. That yields exactly the contract the control plane promises:
   * a registry change is picked up by the NEXT flush, and the sync paths follow it
   * from then on. Seeded from env/defaults so behaviour before the first flush is
   * identical to pre-B1.
   */
  private lastAgenticContext: AgenticContextKnobs;
  private readonly enabled: boolean;
  private readonly envMinIntervalMs?: number;
  /**
   * TASK-940 — the EFFECTIVE realtime budgets, refreshed by
   * {@link resolveRealtimeBudgets} on every flush. Was seven `readonly` fields
   * read once in the constructor, which made every one of them a redeploy.
   *
   * Held as one object rather than seven fields for the same reason
   * `lastAgenticContext` is: the synchronous consumers (`subscribeToLiveSummary`'s
   * heartbeat, the durable-snapshot gate) cannot await, so they read the last
   * resolved snapshot — and one snapshot updated atomically per flush cannot be
   * half-new the way seven independently-assigned fields can.
   */
  private realtimeBudgets: RealtimeBudgets;
  /**
   * TASK-1000 — `(declaredMaxTokens, sectionCount)` pairs already reported as raised to the
   * template floor. Process-lifetime, unbounded only in the number of DISTINCT mis-sized
   * agent/template pairings a deployment has, which is at most the size of its agent catalogue.
   */
  private readonly budgetFloorReported = new Set<string>();
  /**
   * The env OVERRIDES for the four budgets that kept one, or undefined where the
   * deployment does not pin them. Captured, never treated as the effective value:
   * the authority is the `consultation.realtime.*` descriptor resolved per flush.
   * Two (`heartbeatMs`, `statsTtlSec`) had their env names RETIRED — nothing set
   * either in any deployment or any fixture. `durableSnapshotMs` kept its name
   * because three fixtures set it (one to `0`, a meaningful value) through a
   * harness that wires no settings facade at all.
   */
  private readonly envRealtimeBudgets: Partial<RealtimeBudgets>;
  /**
   * TASK-891 B1 — the ENV OVERRIDE for the realtime TEXT budget, or `undefined` when
   * unset. Captured here, never used as the effective value: the authority is the
   * `consultation.realtime.textTimeoutMs` descriptor, resolved per flush.
   */
  private readonly envTextTimeoutMs?: number;
  /**
   * TASK-891 B1 — the EFFECTIVE realtime TEXT budget for the flush in progress
   * (stored value → env override → descriptor code default), refreshed by
   * {@link resolveTextTimeoutMs} on every flush. Seeded from env/default so the
   * value before the first flush is the same one the flush would resolve.
   */
  private textTimeoutMs: number;
  /**
   * Backoff before the ONE re-post of a live TEXT call TEXT refused with 503 `CONCURRENCY_LIMIT`
   * (its provider queue was full for this request). Short on purpose: the live note is on the
   * clinician's screen, and a longer wait is better spent on the next flush. See `postLiveText`.
   */
  private textConcurrencyRetryMs = 1500;

  /**
   * TASK-1079 r9 lane V (c) — the least a failed turn waits before it re-runs itself with no new speech
   * behind it (the min-interval floor applies too, whichever is longer). A mechanism bound, not a
   * tuning knob: it only keeps an outage from being polled in a tight loop.
   */
  private failedTurnRetryFloorMs = 2000;
  // `textProvider` / `textModel` were here, seeded from `LIVE_DOC_TEXT_PROVIDER` /
  // `LIVE_DOC_TEXT_MODEL`. TASK-940 deleted both: all three TEXT call sites
  // overwrite the pair from `resolveTextSelection`, and the module imports
  // `HarnessPolicyServiceModule`, so the env seed was unreachable in every
  // deployed path — while contradicting TASK-876's rule that the tenant's
  // assigned TEXT_GENERATION agent selects and an engine id is never an env var.
  /**
   * TASK-932 D-4 - the env OVERRIDE for the groundedness gate, or undefined when
   * the deployment does not pin it. It is no longer the answer: the stored
   * `liveDoc.groundedness.enabled` row wins, resolved per flush against the
   * session tenant. Kept as the fallback for an unwired settings graph, the same
   * shape `envTextTimeoutMs` uses one field above.
   */
  private readonly envGroundednessEnabled?: boolean;
  /**
   * The EFFECTIVE groundedness gate for the flush in progress. Was `readonly`
   * and read ONCE in the constructor, which is what made turning the gate on a
   * RESTART - and made a per-tenant rollout impossible. Refreshed by
   * {@link resolveGroundednessEnabled} on every flush.
   */
  private groundednessEnabled: boolean;
  /**
   * The registry's `envDefaults` object, held by IDENTITY so a per-flush refresh
   * of `groundedness` is visible to `LiveToolRegistry.isEnabled` without giving
   * the registry a second way to be told the same fact. `ner`/`vitals` are
   * unconditional and stay literal.
   */
  private readonly toolEnvDefaults: { ner: boolean; vitals: boolean; groundedness: boolean };
  /**
   * TASK-940 — the groundedness tool's dependency bundle, held by IDENTITY by
   * `LiveToolRegistry` (a session's tool plan is frozen at start). Its three
   * numeric budgets are mutated in place by {@link resolveRealtimeBudgets}, which
   * is the only way a later flush's resolved value reaches a plan already built —
   * exactly the mechanism `toolEnvDefaults` uses for the groundedness GATE.
   */
  private readonly groundednessToolBudgets: {
    httpService: HttpService;
    guardrailServiceUrl: string;
    logger: LiveDocumentationService['logger'];
    secretsService?: SecretsService;
    timeoutMs: number;
    maxRetries: number;
    retryBackoffMs: number;
  };
  /**
   * The config-driven tool layer. Owns the two executors the flush
   * dispatches (`nlp.classify-tokens`, `guardrail.groundedness`) and answers
   * "does the session's frozen plan enable this key?". Executors are constructed
   * lazily inside it, so a plan that disables a tool never builds one.
   */
  private readonly toolRegistry: LiveToolRegistry;
  /**
   *  — per-section writes with per-section OCC. Constructed lazily
   * on first use because its repository dependency is optional.
   */
  private sectionStore?: DocumentSectionStore;

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    @Inject(IRedisCacheService) private readonly cacheService: IRedisCacheService,
    private readonly redisSubscriber: RedisSubscriberService,
    @Optional() private readonly audioBridge?: StreamingAudioBridgeService,
    @Optional() @Inject(ContextItemRepository) private readonly contextItemRepository?: ContextItemRepository,
    // Resolver for the tenant's effective TEXT {provider, model}.
    @Optional() @Inject(HarnessPolicyService) private readonly harnessPolicyService?: HarnessPolicyService,
    // X-Service-Token for the guardrail groundedness hop
    // (SecretsService is provided by the @Global SecretsModule). Optional so unit
    // fixtures and non-DI construction paths compile; when unset an empty token is
    // sent (the guardrail's empty-token dev bypass).
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // Ordered per-flush trajectory emitter. Optional + trailing so
    // existing positional test fixtures and non-DI paths compile; production DI
    // (apps/api consultation module) supplies it. A trajectory failure is
    // fire-and-forget and can NEVER break the live flush (see recordFlushTrajectory).
    @Optional() @Inject(IAgentTrajectoryService) private readonly trajectoryService?: IAgentTrajectoryService,
    // Governed read facade for `agentic.context.*`.
    // Optional + trailing so existing positional fixtures keep their arity; absent
    // ⇒ env/code-default resolution.
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
    // Resolves the SYSTEM `nlp.ner` routing election for injection into the
    // live-plane NLP call (`resolveNerModelInjection`). Optional + trailing so
    // existing positional fixtures keep their arity; absent ⇒ the NER hop is
    // refused with a 503 naming the key (fail-closed).
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routingPolicies?: IAiRoutingPolicyService,
    // CLS accessor for the SYSTEM-pin the resolver needs (this service is not
    // otherwise request-scoped). `ClsService` is provided by the globally-
    // registered `ClsModule` (see the class doc above). Optional + trailing so
    // existing positional fixtures keep their arity; absent ⇒ the resolver call
    // is skipped defensively — see `NlpExtractionTool` in `live-tool-registry.ts`.
    @Optional() private readonly cls?: ClsService<IActiveUserContext>,
    // The NARROW port that resolves the session's governed agent
    // ONCE at start(). Deliberately NOT PromptAssemblyService (C1 DR-3): the
    // live prompt is a bespoke prefix-cache-ordered concatenation, not the
    // template-assembly pipeline. Optional + trailing so existing positional
    // fixtures keep their arity; ABSENT ⇒ the service synthesizes the
    // code-default snapshot locally from the in-code constants, i.e. behavior
    // byte-identical to pre-C3.
    @Optional() @Inject(ILiveAgentResolver) private readonly liveAgentResolver?: ILiveAgentResolverPort,
    // the SHARED TEXT enrichment path. TEXT holds no endpoint or
    // credential of its own since lane B (`70eec34d5`) deleted its
    // per-provider env plane, so an outgoing `/api/v1/generate` body without a
    // `provider_overrides` entry fails closed with 503
    // PROVIDER_CREDENTIALS_MISSING — which is exactly what this, the
    // highest-volume TEXT hop in the platform, was doing on every flush.
    // Optional + trailing so existing positional fixtures keep their arity.
    @Optional() @Inject(TextRequestEnrichmentService) private readonly textRequestEnrichment?: TextRequestEnrichmentService,
    // the clinical-document SHAPE catalog. Optional + trailing so
    // existing positional fixtures keep their arity; ABSENT ⇒ every session
    // serves the compiled PLATFORM shape, i.e. behavior equivalent to the
    // hardcoded four-section format this ticket replaced.
    @Optional() @Inject(IDocumentTemplateService) private readonly documentTemplateService?: IDocumentTemplateServicePort,
    // the SUBSTRATE GATE's read half. Carries the durable
    // governing-engine marker `ConsultationWorkflowDispatchService` writes; the
    // same row `LoopContextSignalService.standDownForTenantWorkflow` reads before
    // every loop signal. Optional + trailing so existing positional fixtures keep
    // their arity; ABSENT ⇒ the gate cannot resolve and FAILS OPEN to this engine,
    // because a consultation documented by the default engine is a better
    // clinical outcome than one documented by nobody.
    @Optional() @Inject(ConsultationRepository) private readonly consultationRepository?: ConsultationRepository,
    // the realtime LANE's two resolution hops: which definition the
    // tenant assigned, and that definition's compiled config. Both optional and
    // trailing; ABSENT ⇒ every session serves PLATFORM_REALTIME_LANE, which
    // encodes today's behaviour.
    @Optional() @Inject(IWorkflowAssignmentService) private readonly workflowAssignments?: IWorkflowAssignmentService,
    @Optional() @Inject(WorkflowDefinitionRepository) private readonly workflowDefinitionRepository?: WorkflowDefinitionRepository,
    //  — per-section persistence. Optional + trailing; ABSENT ⇒
    // section writes report `unavailable` and the whole-document payload still
    // publishes, so the clinician never loses the feed to a persistence outage.
    @Optional() @Inject(DocumentSectionRepository) private readonly documentSectionRepository?: DocumentSectionRepository,
    // Lane R (R1) — the two halves the live GRAMMAR pass needs, both optional and trailing so
    // existing positional fixtures keep their arity.
    //
    // `promptTemplateRepository` resolves the correction prompt from the NODE's own
    // `promptTemplateId` binding. The prompt is CONFIG (`00-project-context.md` §Configuration
    // Principles), so there is deliberately NO in-code default to fall back to: an unbound or
    // unapproved template DEGRADES the node with a named reason rather than substituting a
    // literal nobody governs.
    @Optional() @Inject(PromptTemplateRepository) private readonly promptTemplateRepository?: PromptTemplateRepository,
    // `liveAssist` publishes the proposals onto the EXISTING clinician-assist plane — the same
    // `consultation:live-assist:{id}` channel the durable engine publishes to, folded by the same
    // service. A second transport for one payload is how two feeds come apart.
    @Optional() @Inject(HarnessLiveAssistService) private readonly liveAssist?: HarnessLiveAssistService,
    // TASK-876 — resolves a `core.agent` node's `agentRef` (explicit slug + version pin, fail
    // closed on drift) into the agent's model / instruction / parameters / fallback chain.
    // Optional + trailing so every positional fixture keeps its arity; absent ⇒ a `core.agent`
    // on the realtime lane degrades with a named reason (never the tenant default).
    @Optional() @Inject(TextAgentResolverService) private readonly textAgents?: TextAgentResolverService,
    // TASK-890 §3.13 (OD-E) — the realtime lane was the second unmetered production LLM path:
    // it posts to `apps/text` directly, so nothing upstream could count it and no plan ceiling
    // could bound it. Both are @Optional + trailing, so every positional fixture keeps its
    // arity and a composition without them behaves exactly as before — metering is additive and
    // must never become a precondition for documenting a consultation.
    @Optional() @Inject(IEntitlementsService) private readonly entitlements?: IEntitlementsService,
    @Optional() @Inject(IUsageLedgerService) private readonly usageLedger?: IUsageLedgerService,
    // TASK-930 (G-1) — resolves a slug-form `core.agent` reference to the agent's TASK, which is
    // what decides WHICH capability the node runs (`SPEECH_TO_TEXT` → transcribe,
    // `NAMED_ENTITY_RECOGNITION` → extractEntities, `TEXT_GENERATION` → generateDocument). The
    // task-agnostic resolver, not `TextAgentResolverService`: the whole point is that the task is
    // not known before the agent is resolved. Optional + trailing so every positional fixture
    // keeps its arity; ABSENT ⇒ `CoreAgentHandler` falls back to TEXT_GENERATION exactly as it did
    // before this ticket, which is why the read-out reports that same fallback.
    @Optional() @Inject(AgentResolverService) private readonly agentResolver?: AgentResolverService,
    // TASK-932 D-9 — how a WARM-START (`onStart`) node actually generates. The GRAPH decides that
    // the warm start happens and which agent it names; this runs it, over the pre-summary
    // pipeline that already exists (`live-pre-summary.port.ts` documents the seam it does not
    // close). Optional + trailing so every positional fixture keeps its arity; ABSENT ⇒ a graph
    // that declares a warm start publishes `degraded: warm_start_unwired` rather than silently
    // doing nothing, because a panel that never resolves is the skeleton-forever defect again.
    @Optional() @Inject(ILivePreSummaryRunner) private readonly preSummaryRunner?: ILivePreSummaryRunnerPort,
    // TASK-932 R-16a — the two halves of the clinician's EFFECTIVE DNA writing style, resolved
    // at the live HANDOFF so the durable finalizer's `{{context.dna_style_text}}` renders. The
    // repository supplies the report (id + ciphertext); `ConfigResolver` answers the tenant AND
    // doctor gate the doctor-facing reads already respect. Optional + trailing so every
    // positional fixture keeps its arity; ABSENT ⇒ the handoff carries no style and the note is
    // finalized in plain clinical prose, which is what the seeded instruction's
    // `default("")` already means. Never a substituted default: a style nobody enabled must not
    // shape a clinical note.
    @Optional() @Inject(DnaWritingStyleReportRepository) private readonly dnaReportRepository?: DnaWritingStyleReportRepository,
    @Optional() @Inject(ConfigResolver) private readonly configResolver?: ConfigResolver,
    // TASK-943 — resolves `current_department` for the agent's declared trigger context. Optional +
    // trailing so every positional fixture keeps its arity; ABSENT ⇒ the name falls back to
    // `buildPreSummaryVariables`' documented default, exactly as `PromptAssemblyService` does when
    // its own department lookup cannot answer. The note must still be produced.
    @Optional() @Inject(DepartmentRepository) private readonly departmentRepository?: DepartmentRepository,
    // TASK-959 §3.1 — which device a SELF-HOSTED engine ran on. This is the highest-frequency
    // generation path there is (one call per flush, per open consultation) and it runs on the
    // platform's own engines by default, so without the device every one of those calls was
    // billed for its tokens and nothing else. Optional + trailing like the ledger above it.
    @Optional() @Inject(IComputeDeviceResolver) private readonly computeDevice?: IComputeDeviceResolver,
    // TASK-999 (D-2(c)) — the live lane extracted entities on every flush, published them and
    // then threw them away, so a consultation documented entirely through this lane had an
    // entity count of zero forever. Optional + trailing like every dependency above it: absent
    // ⇒ the flush behaves exactly as it did before, entities are published and not persisted.
    @Optional() @Inject(NamedEntityRepository) private readonly namedEntityRepository?: NamedEntityRepository,
    // Announces an STT session this service's re-bind superseded
    // (`STT_SESSION_SUPERSEDED_EVENT`). Optional + trailing like every dependency above it; absent
    // ⇒ the re-bind still happens and the superseded session ends by its own idle reaper, as before.
    @Optional() private readonly eventEmitter?: EventEmitter2,
    // TASK-1045 — composes the consultation's note plan at the handoff, so the durable finalizer
    // executes it rather than writing the note from the live lane's running text. Optional +
    // trailing like every dependency above it; ABSENT ⇒ the handoff carries the live text, as
    // before. `forwardRef`: the harness-internal service file reaches this one through barrels.
    @Optional()
    @Inject(forwardRef(() => HarnessInternalService))
    private readonly notePlanComposer?: Pick<HarnessInternalService, 'composeNotePlan'>,
    // TASK-1045 — a plan that cannot be composed fails the consultation's processing by name.
    @Optional() @Inject(IConsultationLifecycleGateToken) private readonly lifecycleGate?: IConsultationLifecycleGate,
    // TASK-1050 W2g — the notices a clinician resolved `item_excluded`, read through W2e's shared
    // `guardrailKeepFilter` by the composer exclusion (a BLOCKED item is left out once its notice says so). Optional + trailing like every dependency
    // above it; ABSENT ⇒ only WITHHELD items are excluded, BLOCKED ones stay composed (and re-block).
    @Optional() @Inject(GuardrailNoticeRepository) private readonly guardrailNoticeRepository?: GuardrailNoticeRepository,
    // TASK-1050 W2g round 3 — W2e's hold entry, for the BLOCKED notices this lane meets (a 422 block, and
    // the 503 redaction hold no evaluation record carries). Optional + trailing like every dependency
    // above it; ABSENT ⇒ the lane never enters a hold itself (it still keeps the last good note).
    @Optional() @Inject(IGuardrailHoldService) private readonly guardrailHolds?: Pick<GuardrailHoldService, 'enterGuardrailHold'>,
    // TASK-1057 — the platform reason policy for the engine kill-switch write. Optional + trailing
    // like every dependency above it; ABSENT ⇒ no policy is consulted.
    @Optional() @Inject(ActionConfirmationService) private readonly confirmations?: ActionConfirmationService,
    // TASK-1059 C-0 — the runtime medical judge over the flush's narrative CONTEXT (OD-5/OD-8/OD-9).
    // Optional + trailing like every dependency above it; ABSENT ⇒ nothing is judged here (the
    // composer is unchanged), which is what keeps every positional fixture byte-identical.
    @Optional() @Inject(IContextMedicalJudgeService) private readonly contextJudge?: IContextMedicalJudgeService,
    // When the consultation's current encounter STARTED — the late join leaves out a cached note
    // written before it (an earlier encounter's). Optional + trailing; ABSENT ⇒ the cached note is
    // replayed as before.
    @Optional() @Inject(ConsultationEncounterRepository) private readonly encounterRepository?: Pick<ConsultationEncounterRepository, 'findBySeq'>,
    // TASK-1102 (AC-5) — the ONE template resolver: the explicit choice and the doctor / department
    // / tenant bindings, around the workflow's own template. Optional + trailing; ABSENT ⇒ the
    // workflow's template or the tenant default, exactly as before.
    @Optional()
    @Inject(IDocumentTemplateResolutionService)
    private readonly templateResolution?: Pick<IDocumentTemplateResolutionService, 'resolveForConsultation'>,
    // TASK-1102 W4 (A1) — the AC-9 writing-style tier chain for the live HANDOFF's style text and
    // rules, and the house-style table its department / hospital profiles live in. Optional +
    // trailing; ABSENT resolver ⇒ the doctor's latest report, exactly as before.
    @Optional()
    @Inject(IWritingStyleResolutionService)
    private readonly writingStyles?: Pick<IWritingStyleResolutionService, 'resolveWritingStyle'>,
    @Optional() @Inject(DnaHouseStyleRepository) private readonly houseStyleRepository?: DnaHouseStyleRepository,
    // TASK-1101 (AC-5, OD-3a) — a STOPPED manual-mode consultation holds its governed handoff until a
    // summary request releases the current transcript state. Unwired ⇒ STOPPED is ended (pre-1101).
    @Optional()
    @Inject(ISummaryTriggerService)
    private readonly summaryTrigger?: Pick<ISummaryTriggerService, 'isManual' | 'isReleased'>,
    // TASK-1182 AC-1 — a PINNED slug-form `core.agent` describes its pinned version (PUBLISHED or
    // DEPRECATED, OD-21), the same resolver the harness's by-version route uses. Optional + trailing;
    // ABSENT ⇒ the pre-TASK-1182 refusal of any pin that is not the active version.
    @Optional()
    @Inject(AgentVersionResolverService)
    private readonly agentVersions?: Pick<AgentVersionResolverService, 'resolveVersion'>,
    // TASK-1183 OD-9 — citations off ⇒ the relayed live note carries no inline labels. Optional +
    // trailing; ABSENT ⇒ the frames are relayed as published.
    @Optional() @Inject(NoteCitationPolicyService) private readonly citationPolicy?: Pick<NoteCitationPolicyService, 'resolve'>,
  ) {
    this.nlpServiceUrl = this.configService.get<string>('NLP_URL') ?? 'http://localhost:8864';
    this.textServiceUrl = this.configService.get<string>('TEXT_URL') ?? 'http://localhost:8862';
    // Capture only the ENV OVERRIDES here. The effective values are
    // resolved per call in `resolveAgenticContext` so a control-plane write lands
    // on the next flush with no redeploy. `LIVE_DOC_*` keys stay supported as the
    // operational lane, but they now LOSE to a stored registry value.
    this.envSegmentThreshold = readNumericEnv(this.configService, 'LIVE_DOC_SEGMENT_THRESHOLD');
    this.envDebounceMs = readNumericEnv(this.configService, 'LIVE_DOC_DEBOUNCE_MS');
    this.envLiveDeltaMaxChars = readNumericEnv(this.configService, 'AGENTIC_CONTEXT_LIVE_DELTA_MAX_CHARS');
    this.envTokenBudgetPerRun = readNumericEnv(this.configService, 'AGENTIC_CONTEXT_TOKEN_BUDGET_PER_RUN');
    const rawMode = this.configService.get('AGENTIC_CONTEXT_TRANSCRIPT_MODE');
    this.envTranscriptMode = rawMode === undefined || rawMode === null ? undefined : toTranscriptMode(rawMode);
    this.lastAgenticContext = this.envFallbackContext();
    // TASK-940 — the seven former constructor freezes. Env is captured as an
    // OVERRIDE for the four that kept one; the effective values are re-resolved
    // per flush by `resolveRealtimeBudgets`, so a registry write governs the next
    // flush with no redeploy. Seeded here so the value before the first flush is
    // the one that flush would resolve.
    this.envRealtimeBudgets = {
      durableSnapshotMs: readNumericEnv(this.configService, 'LIVE_DOC_DURABLE_SNAPSHOT_MS'),
      textMaxTokens: readNumericEnv(this.configService, 'LIVE_DOC_TEXT_MAX_TOKENS'),
      groundednessTimeoutMs: readNumericEnv(this.configService, 'LIVE_DOC_GROUNDEDNESS_TIMEOUT_MS'),
      groundednessMaxRetries: readNumericEnv(this.configService, 'LIVE_DOC_GROUNDEDNESS_MAX_RETRIES'),
      groundednessRetryBackoffMs: readNumericEnv(this.configService, 'LIVE_DOC_GROUNDEDNESS_RETRY_BACKOFF_MS'),
    };
    this.realtimeBudgets = this.realtimeBudgetFallback();
    // Kill-switch (P2): any value other than the literal 'false' keeps it on.
    this.enabled = String(this.configService.get('LIVE_DOC_ENABLED') ?? 'true') !== 'false';
    // Min ms between TEXT calls for one session — protects the small local LM pool (P0-A).
    //
    // TASK-939 R7 — the env value is an OVERRIDE now, not the answer: the effective value is
    // re-resolved per flush through `agentic.context.liveFlush.minIntervalMs`, so a super admin's
    // registry write governs the very next flush with no redeploy. Seeded here so the value before
    // the first flush is the one that flush would resolve.
    this.envMinIntervalMs = readNumericEnv(this.configService, 'LIVE_DOC_MIN_INTERVAL_MS');
    // Bounded live-generation params (P0-B).
    // TASK-891 B1 — the env value is an OVERRIDE, not the answer, and it loses to a
    // stored registry value. The old hard-coded `?? 20000` fallback sat below the
    // measured p50 of the generation it bounded, so every realtime flush timed out.
    this.envTextTimeoutMs = readNumericEnv(this.configService, 'LIVE_DOC_TEXT_TIMEOUT_MS');
    this.textTimeoutMs = this.envTextTimeoutMs ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY];
    // TTL on the per-session Redis stats snapshot + active set. A
    // crashed/quiet session falls out of the admin "live" list after this window;
    // refreshed on every flush so an actively-flushing session stays visible.
    // Output groundedness gate. Off by default (dev/CI bypass); enabling is
    // the clinical/ops rollout
    // step and requires the guardrail's self-hosted NLI model staged. Degrade-safe →
    // fail-CLOSED: a blip is absorbed by a bounded retry, a sustained outage marks
    // segments `unverified` — an error path can NEVER mark `grounded`.
    this.guardrailServiceUrl = this.configService.get<string>('GUARDRAIL_URL') ?? 'http://localhost:8863';
    // TASK-932 D-4 - the env value is an OVERRIDE for an unwired settings graph,
    // not the answer: `resolveGroundednessEnabled` re-resolves the stored
    // `liveDoc.groundedness.enabled` row against the session tenant on every
    // flush. Seeded here so the value before the first flush is the one that
    // flush would resolve.
    this.envGroundednessEnabled = readBooleanEnv(this.configService, 'LIVE_DOC_GROUNDEDNESS_ENABLED');
    this.groundednessEnabled = this.envGroundednessEnabled ?? false;

    // `envDefaults` is the PRE-C4 answer for every tool: NER and
    // vitals always ran; groundedness ran iff `LIVE_DOC_GROUNDEDNESS_ENABLED`.
    // A plan entry of `enabled: null` ("follow the platform default", distinct
    // from `false`) resolves to exactly these — which is why an unconfigured
    // `toolConfig` reproduces today's behavior byte for byte.
    // Held by identity - see the field's doc.
    this.toolEnvDefaults = { ner: true, vitals: true, groundedness: this.groundednessEnabled };
    this.groundednessToolBudgets = {
      httpService: this.httpService,
      guardrailServiceUrl: this.guardrailServiceUrl,
      logger: this.logger,
      secretsService: this.secretsService,
      timeoutMs: this.realtimeBudgets.groundednessTimeoutMs,
      maxRetries: this.realtimeBudgets.groundednessMaxRetries,
      retryBackoffMs: this.realtimeBudgets.groundednessRetryBackoffMs,
    };
    this.toolRegistry = new LiveToolRegistry({
      nlp: {
        httpService: this.httpService,
        nlpServiceUrl: this.nlpServiceUrl,
        logger: this.logger,
        cls: this.cls,
        routingPolicies: this.routingPolicies,
        secretsService: this.secretsService,
      },
      // TASK-940 — the three numeric budgets are MUTATED in place by
      // `resolveRealtimeBudgets` rather than re-passed, because `LiveToolRegistry`
      // captures this object by identity in a session's frozen tool plan. Same
      // mechanism `toolEnvDefaults` uses one line below, and for the same reason:
      // reassigning a field on the service would never reach a plan already built.
      groundedness: this.groundednessToolBudgets,
      envDefaults: this.toolEnvDefaults,
    });
  }

  /**
   * Boot-time kill-switch wiring: seed the in-memory override
   * mirror from Redis (so a persisted toggle survives restart) and subscribe to
   * the control channel so a toggle on any instance updates this instance's
   * mirror live — no restart required.
   */
  async onModuleInit(): Promise<void> {
    await this.refreshEngineOverride();
    try {
      const config$ = await this.redisSubscriber.subscribeToChannel(this.CONFIG_CONTROL_CHANNEL);
      if (config$) {
        this.configSubscription = config$.subscribe({
          next: (raw: string) => this.applyEngineConfigMessage(raw),
          error: () => {
            /* config-channel errors are non-fatal */
          },
        });
      }
    } catch (error) {
      this.logger.warn({ message: 'Failed to subscribe to live-doc config channel', error: error instanceof Error ? error.message : String(error) });
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.configSubscription?.unsubscribe();
    for (const consultationId of [...this.sessions.keys()]) {
      try {
        await this.stop(consultationId);
      } catch {
        // best-effort teardown on shutdown
      }
    }
  }

  // ------------------------------------------------------------------
  // Session lifecycle
  // ------------------------------------------------------------------

  /** Begin watching a consultation. Idempotent — restarting reuses the session. */
  start(params: StartLiveDocumentationParams): void {
    // Feature kill-switch: never spin up a watcher when
    // disabled. The effective flag is the runtime Redis override when present,
    // else the `LIVE_DOC_ENABLED` env default — resolved synchronously from the
    // in-memory mirror so this stays on the recording controller's hot path.
    if (!this.isEngineEnabled()) {
      this.logger.warn({ message: 'Live documentation disabled (kill-switch) — start ignored', consultationId: params.consultationId });
      return;
    }

    const existing = this.sessions.get(params.consultationId);
    const captureGroup = validCaptureGroup(params.captureGroup) ?? captureGroupFromSessionIds(params.sessionIds, existing?.captureGroup);
    if (existing) {
      // TASK-1100 L7b — re-bind to a capture group: members are added or superseded one by one,
      // and nothing the session accumulated is reset (a sibling joining is not a new session).
      if (captureGroup) {
        this.bindCaptureGroup(existing, captureGroup, { announce: true });
        return;
      }
      // TASK-1100 review A — an ungrouped start naming a member already attached is a re-start of
      // that member, not a new stream: the group (its siblings with it) is kept.
      if (params.sessionId && existing.captureGroup?.taps.has(params.sessionId)) return;
      // An ungrouped start over a group supersedes every member and returns to the single stream.
      if (params.sessionId && existing.captureGroup) {
        this.unbindCaptureGroup(existing, { release: true, supersedingSessionId: params.sessionId, announce: true });
        existing.sessionId = undefined;
        this.attachSttStream(existing, params.sessionId);
        return;
      }
      // Re-bind a (possibly new) STT session without losing accumulated state.
      if (params.sessionId && params.sessionId !== existing.sessionId) {
        const superseded = existing.sessionId;
        this.attachSttStream(existing, params.sessionId);
        if (superseded) this.announceSupersededSttSession(existing, superseded, params.sessionId);
      }
      return;
    }

    // A GENUINELY NEW session (the re-bind above has already returned) restarts
    // `generation` at 0, so the per-section staleness watermark left behind by
    // the PREVIOUS session must go with it. The store is memoized for the life
    // of this process, so without this every flush of a consultation's second
    // session is refused as `stale-generation`: no row written, no
    // `section.patch` published, and the clinician watches an empty live note.
    // Observed on a live stack; pinned by `live-documentation.session-generation.test.ts`.
    //
    // Reset on START rather than on stop() deliberately — a session that crashed,
    // lost its owner lock, or was stood down by the substrate gate never reaches
    // stop(), and those are exactly the ones whose watermark would poison the next.
    this.sections().forget(params.consultationId);
    // TASK-1001 — and the PREVIOUS session's terminal snapshot with it (a resumed recording).
    // Issued here, synchronously inside start(), so the command is on the wire before the
    // recording controller answers — ahead of any subscribe that answer prompts.
    void this.clearStaleTerminalSnapshot(params.consultationId);

    const session = this.newSessionState(captureGroup ? { ...params, sessionId: undefined } : params);
    this.sessions.set(params.consultationId, session);

    if (captureGroup) {
      // A fresh session has nothing to supersede: the lifecycle superseded by the durable binding.
      this.bindCaptureGroup(session, captureGroup, { announce: false });
    } else if (params.sessionId) {
      this.attachSttStream(session, params.sessionId);
    }

    // Claim single-owner lock + subscribe to the cross-instance control channel so a
    // `stop` routed to a different instance can tear this owner down (P1-A). Fire-and-
    // forget so `start` stays synchronous for the recording controller.
    void this.claimOwnership(session);

    // Resolve and FREEZE the session's governing agent once,
    // here. Kicked off fire-and-forget (same shape as `claimOwnership`) so
    // `start()` stays synchronous for the recording controller; `flush()` awaits
    // the memoized promise, which is already settled by the second flush.
    //
    // Kicked off AFTER the substrate read below: the snapshot is frozen for the session's
    // encounter, which that read freezes, so the agent waits for it rather than reading the row twice.
    // task 13 — the lane the flush will walk, and the SUBSTRATE GATE.
    // Same fire-and-forget shape as the two above so `start()` stays synchronous
    // for the recording controller; `flush()` awaits the memoized promises, and
    // the gate additionally tears this session down when it resolves to "stand
    // down", so a governed consultation leaves no timers or locks behind.
    //
    // the ORDER is now load-bearing. The gate's answer depends on the MODE, and
    // the mode IS the frozen lane (`null` ⇒ legacy flush, a lane ⇒ graph executor), so the lane
    // promise must exist before the gate can await it. Kicking both off here rather than
    // chaining them keeps the lane resolving concurrently with the gate's own consultation read.
    session.lanePromise = this.ensureLaneResolved(session);
    session.substratePromise = this.ensureSubstrateResolved(session);
    session.agentPromise = this.ensureAgentResolved(session);
    // Same fire-and-forget shape, same reason: freeze the document
    // shape at session start so a mid-consultation publish cannot change the
    // note being produced. `flush()` awaits the memoized promise.
    //
    // TASK-891 D7 — AFTER the lane, and that order is load-bearing: the note's shape is
    // named by the governing workflow's realtime summary node, so the template cannot be
    // resolved until the lane it is named on exists.
    //
    // TASK-946 D2 — and AFTER the substrate read, which is the second load-bearing edge. The
    // shape is named by the summary node the VISIT BRANCH reaches, and the visit type is frozen
    // off the consultation row by `ensureSubstrateResolved`. Kicked off in this order (and
    // awaited inside `ensureTemplateResolved`) so the branch is evaluated against a frozen
    // `session.visitType` rather than against `undefined` — which is exactly what the previous
    // ordering would have handed it.
    session.templatePromise = this.ensureTemplateResolved(session);
    // TASK-932 D-9 — the WARM START, kicked off with the same fire-and-forget shape as everything
    // above it and for the same reason: `start()` is synchronous for the recording controller.
    //
    // It runs IN PARALLEL with the capture session opening, which is the whole point of the
    // `onStart` cadence and of the graph edge that authors it (`n_trigger.next -> n_presummary`
    // sits beside `n_trigger.next -> n_asr`, not before it). Sequencing the pre-summary ahead of
    // capture would make the microphone wait on an LLM call over the patient's whole prior record.
    session.onStartPromise = this.runOnStartNodes(session);

    this.logger.log({ message: 'Live documentation session started', consultationId: params.consultationId, sessionId: params.sessionId });
  }

  /** A fresh session's state — the one shape `start()` registers and a durable rebuild shadows. */
  private newSessionState(params: { consultationId: string; tenantId: string; userId?: string; sessionId?: string }): LiveSession {
    const startedAt = Date.now();
    return {
      consultationId: params.consultationId,
      tenantId: params.tenantId,
      userId: params.userId,
      sessionId: params.sessionId,
      transcriptParts: [],
      transcriptSegments: [],
      transcriptPartsWarned: false,
      transcriptPartsCapLogged: false,
      contextNotes: [],
      pendingSegments: 0,
      segmentCounter: 0,
      generation: 0,
      flushedTranscriptCount: 0,
      lastFlushAt: 0,
      lastDurableAt: startedAt,
      flushCount: 0,
      staleDropCount: 0,
      truncatedDeltaCount: 0,
      deltaShrinkFactor: 1,
      startedAt,
      trajectorySessionId: params.sessionId ?? `${params.consultationId}:${startedAt}`,
      trajectorySeq: 0,
      persistedEntityKeys: new Set<string>(),
    };
  }

  /**
   * TASK-1001 — drop the cached whole-document snapshot when, and ONLY when, it is a TERMINAL one.
   *
   * ## Why
   *
   * `…:last`'s final write at stop is the `closed: true` payload, and it outlives the session by
   * design (a late joiner of a FINISHED consultation is owed it). But when the same consultation
   * records again — a resumed recording — it kept being replayed until the new session's first flush
   * overwrote it: every SDK stops reading at `closed`, and the relay ends the stream there (F5), so a
   * client that (re)connected in that window never saw the resumed recording's note at all.
   *
   * ## Why a compare-and-delete, and not a DEL or an overwrite
   *
   * - Only a TERMINAL payload is removed, and the `closed` payload is written by `stop()` and nothing
   *   else, so a snapshot that is terminal belongs to a session that is over. A live session's note
   *   is never terminal and is never touched — whichever replica this start lands on (the key is
   *   shared in Redis), and however many times start() runs for one consultation. That is what an
   *   unconditional DEL cannot promise: a start on a replica that does not own the running session
   *   would wipe that session's note for every late joiner until its next flush.
   * - ATOMIC (one Lua body, like the owner-lock scripts above), so a snapshot the new session writes
   *   between a read and a delete can never be the one removed.
   * - DELETE rather than overwrite, because there is no true value to overwrite with. An empty note
   *   would tell a snapshot-only client the note is blank; the previous note with `closed` stripped
   *   would present the finished session's per-flush state (`textFailed`, `degradeReason`, stats,
   *   groundedness) as current. Absent is the truth — this session has not produced a note yet — and
   *   a late joiner in that window is still owed the note through the section replay
   *   ({@link loadLiveSummaryLateJoin}): the persisted sections, then this session's warm start, and
   *   an open stream that the first flush's snapshot reaches live.
   *
   * Best-effort: a failure leaves the key to expire with its `SNAPSHOT_TTL` and is logged; it never
   * fails a start.
   */
  private async clearStaleTerminalSnapshot(consultationId: string): Promise<void> {
    const script = `-- live-doc:snapshot:clear-terminal
local cur = redis.call('GET', KEYS[1])
if not cur then return 0 end
local ok, doc = pcall(cjson.decode, cur)
if ok and type(doc) == 'table' and doc['closed'] == true then
  return redis.call('DEL', KEYS[1])
end
return 0`;
    try {
      await this.cacheService.eval(script, 1, this.snapshotKey(consultationId));
    } catch (error) {
      this.logger.warn({
        message: 'Failed to clear the previous session`s terminal live-summary snapshot',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // ------------------------------------------------------------------
  // TASK-932 D-9 — the WARM START (`onStart` cadence)
  // ------------------------------------------------------------------

  /**
   * Run the session's `onStart` nodes ONCE, and publish what happened.
   *
   * ## What makes this a graph step rather than a call the console makes
   *
   * Everything that DECIDES is on the graph: whether a warm start happens at all
   * (`lane.onStart` is empty for every lane that authors none), which agent it is
   * (`agentRef.slug`), that it runs on the realtime lane at the `onStart` cadence, and that it
   * DEGRADES rather than fails (`onError`). The durable interpreter skips the same node with
   * `reason: 'realtime_lane'` whenever a live session owns the run, so exactly one runtime
   * executes it — the invariant TASK-864/TASK-930 made structural, extended to a new cadence
   * rather than worked around.
   *
   * ## NEVER THROWS, NEVER BLOCKS
   *
   * This is background work for a consultation that is already recording. Every failure is a
   * `degraded` event with a PHI-safe reason; nothing here can fail a session, stop a flush, or
   * delay the microphone. `enabled: false` on the node is honoured exactly as the flush lane
   * honours it — an authored-but-switched-off warm start publishes nothing at all, because the
   * tenant turned it off rather than it having gone wrong.
   */
  private async runOnStartNodes(session: LiveSession): Promise<void> {
    let nodes: readonly RealtimeNode[] = [];
    try {
      const lane = session.laneSnapshot !== undefined ? session.laneSnapshot : await (session.lanePromise ?? this.ensureLaneResolved(session));
      nodes = (lane?.onStart ?? []).filter((node) => node.enabled);
    } catch {
      // A lane that cannot be resolved has already been logged by `ensureLaneResolved`, which
      // never rejects; this catch exists only so a future change there cannot take the session
      // down through this path.
      return;
    }
    if (nodes.length === 0) return;

    // The substrate gate can stand this engine down entirely (a governed consultation whose
    // durable run owns the document). Asked BEFORE anything is published: a warm start written
    // beside a document this engine does not own is the same exclusivity hazard as a flush.
    const allowed = session.substrateAllowed ?? (await (session.substratePromise ?? this.ensureSubstrateResolved(session)));
    if (!allowed) return;

    for (const node of nodes) {
      const agentSlug = readAgentRef(node.config)?.slug ?? null;
      await this.publishPreSummary(session, { status: 'running', agentSlug });

      if (!this.preSummaryRunner) {
        this.logger.warn({
          message: 'A warm-start node is authored but no pre-summary runner is wired — publishing a named degrade rather than nothing',
          consultationId: session.consultationId,
          nodeId: node.nodeId,
          agentSlug,
        });
        await this.publishPreSummary(session, { status: 'degraded', error: 'warm_start_unwired', agentSlug });
        continue;
      }

      // `run` is contractually total, so there is no try/catch here by design: a rejection would
      // be a broken implementation of the port, and swallowing it here would hide that.
      const result = await this.preSummaryRunner.run({
        consultationId: session.consultationId,
        tenantId: session.tenantId,
        userId: session.userId ?? null,
        agentSlug,
      });

      await this.publishPreSummary(session, {
        status: result.status,
        agentSlug,
        ...(result.content === undefined ? {} : { content: result.content }),
        ...(result.reason === undefined ? {} : { error: result.reason }),
      });

      this.logger.log({
        message: result.status === 'ready' ? 'Warm-start pre-summary ready' : 'Warm-start pre-summary degraded',
        consultationId: session.consultationId,
        nodeId: node.nodeId,
        agentSlug,
        // PHI-safe: a reason CODE and a LENGTH, never the text.
        reason: result.reason ?? null,
        contentChars: result.content?.length ?? 0,
      });
    }
  }

  /**
   * Publish one `presummary` event on the consultation's live channel.
   *
   * `safeChannelPublish`, not `safePublish`: this is an ADDITIVE event beside the whole-document
   * payload, exactly like `section.patch`, and it must not overwrite the snapshot cache — a
   * client reconnecting mid-consultation asks that cache for the running NOTE, and answering
   * with a pre-summary would replace the clinician's document with its own background material.
   */
  private async publishPreSummary(
    session: LiveSession,
    fields: { status: PreSummaryStatus; content?: string; error?: string; agentSlug?: string | null },
  ): Promise<void> {
    const event: PreSummaryEventDto = {
      event: PRE_SUMMARY_EVENT,
      consultationId: session.consultationId,
      status: fields.status,
      ...(fields.content === undefined ? {} : { content: fields.content }),
      ...(fields.error === undefined ? {} : { error: fields.error }),
      ...(fields.agentSlug ? { agentSlug: fields.agentSlug } : {}),
      updatedAt: new Date().toISOString(),
    };
    const serialized = JSON.stringify(event);
    // Cached BEFORE the publish, so there is no window in which a subscriber sees the live event
    // while a late joiner would still be told there was none.
    await this.cachePreSummary(session.consultationId, serialized);
    await this.safeChannelPublish(this.channel(session.consultationId), serialized);
  }

  /**
   * Remember the last `presummary` event for late join, under its OWN key.
   *
   * The warm start runs in parallel with the capture session opening, so it routinely publishes
   * before the console's SSE stream has subscribed — measured on the dev stack: `degraded` at
   * +29 ms, subscribe at +56 ms, and the panel never appeared. `safeChannelPublish` writes no
   * cache at all, and the whole-document `…:last` key is not available to borrow (answering a
   * reconnect with a pre-summary would replace the clinician's document with its background
   * material), so this is a companion key on the same TTL.
   *
   * Best-effort in its own right: a cache failure costs a LATE joiner its replay and must never
   * cost a live one its event, which is why it neither throws nor short-circuits the publish.
   */
  private async cachePreSummary(consultationId: string, serialized: string): Promise<void> {
    try {
      await this.cacheService.setex(this.preSummaryKey(consultationId), this.SNAPSHOT_TTL, serialized);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to cache the pre-summary for late join (the live publish is unaffected)',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  isActive(consultationId: string): boolean {
    return this.sessions.has(consultationId);
  }

  // ------------------------------------------------------------------
  // Frozen agent identity
  // ------------------------------------------------------------------

  /**
   * The in-code fail-open snapshot (tier 3 of the live chain). Its
   * bytes are PROVEN identical to the seeded SYSTEM live default by the paired
   * sha256 guards, which is the only reason a fail-open tier is acceptable on a
   * clinical surface: it degrades to identical behavior, not different behavior.
   */
  private codeDefaultAgentSnapshot(): FrozenLiveAgentSnapshot {
    return {
      resolvedFrom: 'code-default',
      agentId: null,
      agentName: null,
      promptTemplateId: null,
      promptVersionNumber: null,
      stableUserPrefix: LIVE_DOCUMENT_STABLE_SYSTEM_PREFIX,
      systemPrompt: LIVE_DOCUMENT_SYSTEM_PROMPT,
      toolPlan: DEFAULT_LIVE_TOOL_PLAN,
      frozenAt: new Date().toISOString(),
    };
  }

  /**
   * Resolve-and-freeze the session's agent, with THREE recovery tiers so a
   * cross-instance restart or a crash re-pins the IDENTICAL agent:
   *
   *   1. **Redis adopt** — a snapshot mirrored by the previous owner is adopted
   *      VERBATIM. This is what makes a re-attach on another instance serve the
   *      same bytes rather than silently re-resolving to newer content.
   *   2. **Durable lineage re-pin** — Redis cold but a `LIVE_SOAP_SNAPSHOT` row
   *      exists: re-fetch the pinned, IMMUTABLE `(templateId, versionNumber)`
   *      `PromptVersion` — never "latest" — so the rebuild is byte-identical.
   *   3. **Fresh resolve** — only for a genuinely new session.
   *
   * NEVER REJECTS. Any failure at any tier yields the code-default snapshot, so
   * `flush()` can `await` this without a live consultation ever being able to
   * fail on prompt resolution.
   */
  private async ensureAgentResolved(session: LiveSession): Promise<FrozenLiveAgentSnapshot> {
    // No port wired (legacy fixtures / non-DI construction): synthesize locally
    // and touch nothing — behavior byte-identical to pre-C3, zero I/O.
    if (!this.liveAgentResolver) {
      const snapshot = this.codeDefaultAgentSnapshot();
      session.agentSnapshot = snapshot;
      return snapshot;
    }

    try {
      // The snapshot is frozen for ONE encounter: a revisit's department body is not the first
      // visit's, so a later encounter never adopts or re-pins an earlier encounter's agent.
      const encounterSeq = await this.agentEncounterSeq(session);
      // (1) adopt a mirrored snapshot
      const stored = await this.readStoredAgentSnapshot(session.consultationId, encounterSeq);
      if (stored) {
        session.agentSnapshot = stored;
        this.logger.log({
          message: 'Adopted frozen live-agent snapshot from Redis (cross-instance / restart)',
          consultationId: session.consultationId,
          resolvedFrom: stored.resolvedFrom,
          promptTemplateId: stored.promptTemplateId,
          promptVersionNumber: stored.promptVersionNumber,
        });
        return stored;
      }

      // (2) re-pin from the durable snapshot's lineage block
      const lineage = await this.readDurableAgentLineage(session.consultationId, encounterSeq);
      if (lineage) {
        const rehydrated = await this.liveAgentResolver.rehydrateFromLineage({ tenantId: session.tenantId, lineage });
        if (rehydrated) {
          session.agentSnapshot = rehydrated;
          await this.storeAgentSnapshot(session.consultationId, rehydrated, encounterSeq);
          this.logger.log({
            message: 'Re-pinned frozen live-agent snapshot from the durable LIVE_SOAP_SNAPSHOT lineage',
            consultationId: session.consultationId,
            promptTemplateId: rehydrated.promptTemplateId,
            promptVersionNumber: rehydrated.promptVersionNumber,
          });
          return rehydrated;
        }
      }

      // (3) fresh resolve
      const resolved = await this.liveAgentResolver.resolveForSession({
        consultationId: session.consultationId,
        tenantId: session.tenantId,
      });
      session.agentSnapshot = resolved;
      await this.storeAgentSnapshot(session.consultationId, resolved, encounterSeq);
      return resolved;
    } catch (error) {
      // The port's own contract is never-throws; this is the belt-and-braces
      // half (a Redis outage, a malformed stored snapshot, a broken port impl).
      this.logger.error({
        message: 'Live-agent resolution failed — falling open to the in-code prompt constants',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      const snapshot = this.codeDefaultAgentSnapshot();
      session.agentSnapshot = snapshot;
      return snapshot;
    }
  }

  /**
   * Resolve and FREEZE the session's document template.
   *
   * Deliberately simpler than `ensureAgentResolved`: there is no Redis mirror
   * and no durable lineage re-pin, because a template is not an identity that a
   * second instance must reconstruct byte-identically — it is a pinned row that
   * any instance resolves to the same answer by asking the catalog. Adding a
   * mirror would buy nothing and add a second thing that can go stale.
   *
   * NEVER throws. `resolveForGeneration` already fails open to the platform
   * shape; this catch is the belt-and-braces half for a broken injection.
   *
   * ## TASK-946 D2 — the shape follows the VISIT BRANCH
   *
   * A graph that splits its per-turn summary by visit type names a template on BOTH summary
   * nodes, and the seed declares the new-visit one first, so reading "the first node that names
   * one" froze the new-visit shape on every revisit. The lane already carried the decision, so
   * the fix is to make it: evaluate the lane's conditions ONCE, against the same run context the
   * flush evaluates them against, and take the slug off a node that decision can reach.
   */
  private async ensureTemplateResolved(session: LiveSession): Promise<ResolvedDocumentTemplate> {
    if (!this.documentTemplateService && !this.templateResolution) {
      session.templateSnapshot = PLATFORM_TEMPLATE;
      return PLATFORM_TEMPLATE;
    }

    try {
      // TASK-891 D7 — the slug the GOVERNING WORKFLOW names on its realtime summary node.
      // `resolveForGeneration` has always accepted it; nothing passed it, which is why the
      // traced session logged `templateId: null` and fell through to the platform shape
      // while its own workflow named a template. `null` keeps the previous behaviour
      // exactly: the tenant's default template, then the platform fallback.
      const lane = session.laneSnapshot !== undefined ? session.laneSnapshot : await (session.lanePromise ?? this.ensureLaneResolved(session));
      // TASK-946 D2 — the visit type is frozen by the SUBSTRATE read (`start()` kicks it off
      // immediately before this promise), and the branch cannot be evaluated without it.
      // Awaited rather than re-invoked: a second `ensureSubstrateResolved` would repeat the
      // stand-down decision, and this method must not be able to tear a session down twice.
      if (session.substratePromise) await session.substratePromise;
      const branchHandles = lane && lane.conditions.length > 0 ? resolveBranchHandles(lane, await this.realtimeRunContext(session)) : [];
      const laneSlug = realtimeDocumentTemplateSlug(lane, branchHandles);
      // TASK-1102 (AC-5) — the branch's template is the WORKFLOW tier of the one resolver; with no
      // assignment rows and no explicit choice it resolves exactly what the call below resolves.
      const resolved: ResolvedDocumentTemplate | ResolvedConsultationTemplate = this.templateResolution
        ? await this.resolveSessionTemplate(session, laneSlug)
        : await this.documentTemplateService!.resolveForGeneration(session.tenantId, laneSlug ?? undefined);
      session.templateSnapshot = resolved;
      this.logger.log({
        message: 'Froze the live document template for this session',
        consultationId: session.consultationId,
        templateId: resolved.templateId,
        slug: resolved.slug,
        versionNumber: resolved.versionNumber,
        // WHERE the shape came from: the workflow's own node, or the tenant default.
        requestedSlug: laneSlug,
        // TASK-1102 — and through which tier of the resolver (absent when it is not wired).
        ...(isResolvedConsultationTemplate(resolved) ? { resolvedFrom: resolved.resolvedFrom, resolvedVia: resolved.resolvedVia } : {}),
        // ...and WHICH branch reached it. PHI-safe: node ids and branch handles only. Absent on
        // an unbranched lane, which is every lane authored before the visit-type split.
        visitType: session.visitType ?? null,
        branchHandles: branchHandles.map(({ nodeId, handle, matched }) => ({ nodeId, handle, matched })),
      });
      return resolved;
    } catch (error) {
      this.logger.error({
        message: 'Document template resolution failed — falling open to the platform shape',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      session.templateSnapshot = PLATFORM_TEMPLATE;
      return PLATFORM_TEMPLATE;
    }
  }

  /**
   * TASK-1102 — the session's template through the one resolver. The subject is the consultation
   * row (the doctor and the sticky choice live there), with the visit type the substrate froze so
   * the subject and the branch decision agree.
   *
   * W4 (A8) — the workflow tier is the consultation's real one, as `ExpectedNoteTemplateService`
   * derives it: the `workflowTier` marker stamped at open (or a department PATCH); a row with no
   * marker takes the tier of the cascade row the frozen lane came from (that lane is resolved WITH
   * the consultation's department, `ensureLaneResolved`). An unreadable row resolves from the
   * session alone.
   */
  private async resolveSessionTemplate(session: LiveSession, laneSlug: string | null): Promise<ResolvedConsultationTemplate> {
    // The row only adds the doctor and the choice; without it the session's own department and
    // visit type still resolve the department / tenant tiers.
    const row = this.consultationRepository
      ? await this.consultationRepository.findById(session.consultationId).catch((error: unknown) => {
          this.logger.warn({
            message: 'Consultation row unreadable for template resolution — resolving from the session alone',
            consultationId: session.consultationId,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        })
      : null;
    const workflowTier = readWorkflowTier(row?.metadata) ?? session.laneWorkflowTier ?? null;
    const subject = personalizationSubjectOf(
      row ?? { id: session.consultationId, tenantId: session.tenantId, departmentId: session.departmentId ?? null },
      { visitTypeKey: session.visitType ?? null, workflowTier },
    );
    return this.templateResolution!.resolveForConsultation({ ...subject, tenantId: session.tenantId }, { laneSlug });
  }

  // ------------------------------------------------------------------
  // the substrate gate and the realtime lane
  // ------------------------------------------------------------------

  /**
   * Task 13 — MAY this engine document this consultation, and in WHICH mode?
   *
   * `startRecording` called `start()` after only an ownership and status check
   * (`consultation.controller.ts`), so the hardcoded flush ran for every
   * recording session no matter what the tenant had authored. That is the root
   * cause names, and this is the gate that closes it.
   *
   * Whether a tenant-authored graph took ownership at consultation open is the SAME durable
   * marker the loop plane already consults (`governing-engine.ts`): a well-formed
   * `governingEngine` on `Consultation.metadata`.
   *
   * ── THE CONTRACT ──────────────────────────────────────────────
   *
   * | Governed? | Frozen lane | Outcome |
   * |---|---|---|
   * | no | either | `true` — this engine documents the consultation |
   * | yes | `null` (LEGACY mode) | `false` — stand down, and tear the session down |
   * | yes | a lane (GRAPH mode) | `true` — run the GOVERNING definition's realtime lane |
   *
   * The middle row is task 13 unchanged, and for its original reason: the legacy flush
   * is a hardcoded script that writes a whole document, so running it beside a tenant-authored
   * graph is two engines writing one document.
   *
   * The bottom row is new, and it exists because the premise of a blanket stand-down stopped
   * being true. Since a session with `consultation.realtime.graphExecutor.enabled`
   * walks the REALTIME LANE of a published graph, and the durable interpreter deliberately SKIPS
   * every `lane: 'realtime'` node (`apps/harness/.../interpreter/workflow.py` `_dispatch_node`,
   * `reason="realtime_lane"`). Standing this engine down therefore left the realtime nodes —
   * live NER, the partial summary, the grammar pass — running in NEITHER engine. The realtime
   * lane only ever ran at all because the durable dispatch was failing and no marker was written.
   *
   * Exclusivity still holds in that row, and holds BY CONSTRUCTION rather than by this gate:
   * `buildRealtimeLane` admits only `REALTIME_NODE_TYPES`, so `consultation.persistDraft` and
   * every other durable writer is filtered out of the lane ( The one path that
   * could still put a legacy document on a governed consultation is `flush()`'s fall-back when
   * the lane cannot be WIRED, and {@link LiveDocumentationService.flush} refuses it for a
   * governed session — which is what `session.governedByTenantWorkflow` is frozen for.
   *
   * ── WHY THIS FAILS OPEN ─────────────────────────────────────────────────────
   * Identical reasoning to `LoopContextSignalService.standDownForTenantWorkflow`,
   * and it is worth restating rather than cross-referencing: being wrong in the
   * "stand down" direction leaves the encounter with NO documentation at all,
   * which is clinically worse than one documented by the default engine. So an
   * absent marker, a missing row, an unwired repository and a THROWING read are
   * all "this engine governs". Only a positively-read marker reaches the mode
   * question at all.
   */
  private async ensureSubstrateResolved(session: LiveSession): Promise<boolean> {
    if (!this.consultationRepository) {
      session.governedByTenantWorkflow = false;
      session.substrateAllowed = true;
      return true;
    }

    let governed = false;
    try {
      const consultation = await this.consultationRepository.findById(session.consultationId);
      governed = tenantWorkflowGoverns(consultation?.metadata);
      // The session's encounter off the SAME row read, so stamping a flush costs no extra I/O.
      if (session.snapshotEncounterSeq === undefined) {
        const seq = consultation?.currentEncounterSeq;
        session.snapshotEncounterSeq = typeof seq === 'number' ? seq : null;
      }
      // TASK-932 §3.7 — freeze the declared SOURCE language off the SAME row read, so the run
      // context's `language` costs no extra I/O on the start path. (TASK-1001: it no longer decides
      // the note's output language — see `operatingFrame`.)
      // TASK-1004 D-3 — the typed `spokenLanguageMode` column first, the legacy marker after it.
      session.summaryLanguage = readSpokenLanguageMode(consultation);
      // ...and the visit type off the same row, for the same reason. `forConsultation` is pure.
      //
      // TASK-951 D-3 — the RECORDED value wins over the parent link. A client that stated
      // `visit_type` at `open` knows something the link does not: a first visit at this department
      // for a patient who has a prior consultation elsewhere is still a new visit, and a revisit
      // whose earlier encounter never existed in HOPE is still a revisit. `selectVisitType` falls
      // back to the link whenever nothing was recorded, so an untouched consultation is unchanged.
      session.visitType = DEFAULT_VISIT_TYPE_SERVICE.forConsultation(session.tenantId, {
        isFollowUp: Boolean(consultation?.parentConsultationId),
        recorded: readRecordedVisitType(consultation?.metadata),
      }).key;
      // TASK-943 — and the department, for the third time for the same reason: the agent declares
      // `current_department`, and resolving it from anywhere else would be a second read of a row
      // this line already has in hand.
      session.departmentId = consultation?.departmentId ?? null;
      // TASK-1020 — the prequel and lab results, off this same row. Fire-and-forget like the other
      // start-time resolutions: the flush awaits the memoised promise, which never rejects.
      // TASK-1068 D-1 — and THIS consultation's earlier encounters, so encounter 2's "previous visit"
      // is encounter 1 rather than the client's older record. Live only: the finalizer's plan
      // already carries every encounter of the consultation as its own blocks.
      session.carryContextPromise = this.loadCarryContext(session.consultationId, consultation, { withEarlierEncounters: true });
      // TASK-1181 OD-13/OD-16 — the DNA texts, off this same row, once per consultation.
      session.dnaTextsPromise = this.loadRealtimeDnaTexts(consultation ?? null);
      session.dnaLoadCapMsPromise = this.resolveDnaLoadCapMs(session.tenantId);
    } catch (error) {
      this.logger.warn({
        message: 'Governing-engine marker could not be read — this engine keeps the consultation so it is still documented',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      session.governedByTenantWorkflow = false;
      session.substrateAllowed = true;
      return true;
    }

    session.governedByTenantWorkflow = governed;
    if (!governed) {
      session.substrateAllowed = true;
      return true;
    }

    // GOVERNED — so the MODE decides, and the mode IS the session's frozen lane. Read through
    // the memoized promise `start()` created immediately before this one, so the flag and the
    // graph resolve exactly once between them and the gate can never disagree with what runs.
    const lane = session.laneSnapshot !== undefined ? session.laneSnapshot : await (session.lanePromise ?? this.ensureLaneResolved(session));

    if (lane) {
      session.substrateAllowed = true;
      this.logger.log({
        message: 'Governed by a tenant workflow — running its REALTIME lane; the durable engine owns the document',
        consultationId: session.consultationId,
        laneSource: lane.source,
        definitionSlug: lane.definitionSlug,
        stageCount: lane.stages.length,
      });
      return true;
    }

    session.substrateAllowed = false;
    this.logger.log({
      message:
        'Live documentation stood down — a tenant-authored workflow governs this consultation and the legacy flush would write its document (substrate exclusivity)',
      consultationId: session.consultationId,
    });
    // Release the timers, the STT subscription and the owner lock. Leaving them
    // would keep a session alive that must never publish again.
    if (!session.shadow) void this.stop(session.consultationId, { persistSnapshot: false }).catch(() => undefined);
    return false;
  }

  /**
   * The lane this session's flushes walk, frozen once at `start()`.
   *
   * Three tiers, and only the first is the tenant's:
   *   1. the tenant's assigned `consultation` graph, filtered to its realtime
   *      nodes — this is what makes authoring govern the live plane at all;
   *   2. {@link PLATFORM_REALTIME_LANE} when that resolves to nothing;
   *   3. `null` when the graph executor is not enabled for this tenant, which
   *      routes the flush down the LEGACY path.
   *
   * NEVER throws: every failure resolves to the platform lane or to legacy, and a
   * flush must not fail because a definition could not be read.
   */
  private async ensureLaneResolved(session: LiveSession): Promise<RealtimeLane | null> {
    const enabled = await this.isGraphExecutorEnabled(session.tenantId, session.consultationId);

    if (!enabled) {
      session.laneSnapshot = null;
      return null;
    }

    // W4 (A8) — the cascade runs for the consultation's department, as the durable lane's does.
    const departmentId = await this.laneDepartmentOf(session);
    const resolved = await this.resolveTenantLane(session.tenantId, departmentId, session.consultationId);
    const lane = resolved.lane ?? PLATFORM_REALTIME_LANE;
    session.laneWorkflowTier =
      resolved.lane && resolved.assignmentSource !== 'consultation' && resolved.assignmentSource !== 'platform-default'
        ? workflowTierOfAssignmentSource(resolved.assignmentSource)
        : null;
    session.laneSnapshot = lane;
    this.logger.log({
      message: 'Froze the realtime lane for this session',
      consultationId: session.consultationId,
      laneSource: lane.source,
      definitionSlug: lane.definitionSlug,
      stageCount: lane.stages.length,
    });
    return lane;
  }

  /**
   * TASK-1102 W4 (A8) — the department the session's lane cascade runs for: the one the substrate
   * read already froze, else the consultation row's (`Consultation.departmentId` is the effective
   * department since D-W0-2 a′). The lane and the substrate read run concurrently, so the row is
   * read here when the substrate has not answered yet. Unreadable ⇒ `null` (the tenant tier).
   */
  private async laneDepartmentOf(session: LiveSession): Promise<string | null> {
    if (session.departmentId !== undefined) return session.departmentId;
    if (!this.consultationRepository || !this.workflowAssignments) return null;
    try {
      const row = await this.consultationRepository.findById(session.consultationId);
      return row && row.tenantId === session.tenantId ? (row.departmentId ?? null) : null;
    } catch {
      // swallow-ok: the lane falls back to the tenant tier, as it did before it knew the department.
      return null;
    }
  }

  /**
   * Effective `consultation.realtime.graphExecutor.enabled` for one tenant.
   *
   * Extracted from {@link ensureLaneResolved} so the read-out resolves the flag through
   * the same call a session does. A read-out with its own copy of this cascade would report the
   * engine an admin *configured* rather than the one that will *run*.
   */
  private async isGraphExecutorEnabled(tenantId: string, consultationId?: string): Promise<boolean> {
    // The code default is the last fallback in the cascade, and it is `false`:
    // absence resolves to the LEGACY engine, which is both fail-safe and today's
    // behaviour.
    if (!this.effectiveSettings) return CONSULTATION_GATE_DEFAULTS[CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY];
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY, { tenantId });
      return resolved.value === true || resolved.value === 'true';
    } catch (error) {
      this.logger.warn({
        message: 'Realtime graph-executor flag could not be resolved — running the legacy flush for this session',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * This consultation's OWN selection -> assignment cascade -> ACTIVE PUBLISHED definition ->
   * compiled config -> lane.
   *
   * Returns the assignment's SOURCE alongside the lane because the two answer different
   * questions and only together explain what an admin is looking at: `assignmentSource` says
   * which TIER was consulted, `lane.source` says whether that tier produced an executable lane.
   * They can disagree — a tenant assignment pointing at a definition with no realtime nodes
   * resolves `tenant` + `platform-default`, which is precisely the silent misconfiguration this
   * read-out exists to surface.
   *
   * ## (G1) — the consultation tier, above the cascade
   *
   * let a clinician CHOOSE the workflow at session open. The choice was authorized and
   * honoured by the durable dispatcher, and then dropped here: this function consulted only
   * `workflowAssignments.resolve(...)`, so a clinician who selected workflow B got workflow A's
   * realtime nodes — different live NER, different partial summarization, different grammar
   * pass — while `GET /consultations/:id/workflow` reported B. Silent, and in the direction that
   * looks like success: a note is still produced.
   *
   * So the consultation's own selection is resolved FIRST, and the cascade is not consulted at
   * all when it resolves. Consulting it anyway and discarding the answer would put a second,
   * invisible slug in the logs for an operator to mistake for the one that ran.
   *
   * NEVER throws (unchanged): every failure — an unpublished, foreign or wrong-palette slug, a
   * graph contributing no realtime nodes, an unreadable row — falls back to the cascade, and the
   * cascade falls back to the platform lane. A consultation documented by the tenant default is a
   * better clinical outcome than one documented by nothing.
   */
  private async resolveTenantLane(
    tenantId: string,
    departmentId: string | null,
    consultationId?: string,
  ): Promise<{ lane: RealtimeLane | null; assignmentSource: LiveDocRealtimeAssignmentSource }> {
    // Kept as the FIRST statement so a deployment without the definition repository does exactly
    // what it did before — in particular it performs no consultation read, which is what keeps
    // "the marker is resolved once per session" true for those deployments.
    if (!this.workflowDefinitionRepository) return { lane: null, assignmentSource: 'platform-default' };

    if (consultationId) {
      const selected = await this.resolveConsultationSelectedLane(tenantId, consultationId);
      if (selected) return { lane: selected, assignmentSource: 'consultation' };
    }

    if (!this.workflowAssignments) return { lane: null, assignmentSource: 'platform-default' };
    try {
      const assignment = await this.workflowAssignments.resolve(tenantId, CORE_PALETTE_KEY, departmentId);
      if (!assignment.workflowDefinitionSlug) return { lane: null, assignmentSource: assignment.source };
      const definition = await this.workflowDefinitionRepository.findPublishedBySlug(tenantId, assignment.workflowDefinitionSlug);
      if (!definition?.compiledConfig) return { lane: null, assignmentSource: assignment.source };
      return { lane: buildRealtimeLane(definition.compiledConfig as never), assignmentSource: assignment.source };
    } catch (error) {
      this.logger.warn({
        message: 'Tenant realtime lane could not be resolved — serving the platform lane',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { lane: null, assignmentSource: 'platform-default' };
    }
  }

  /**
   * (G1) — the lane this CONSULTATION selected, or `null` to fall back to the cascade.
   *
   * ## Two recorded selections, read in this order
   *
   * | Key | Claim | Written when |
   * |---|---|---|
   * | `metadata.governingEngine` | the durable interpreter run OWNS this consultation | after a run actually started |
   * | `metadata.workflowSelection` | the clinician ASKED for this workflow | at consultation create |
   *
   * `governingEngine` first, because what actually governs beats what was asked for.
   *
   * AMENDED by. This used to add that the marker was "the weaker of the two here in
   * practice", because it ALSO made {@link ensureSubstrateResolved} stand the whole engine down,
   * so on a live session the lane it selected was never walked. That gate is now MODE-AWARE: in
   * GRAPH mode a governed session stays up and walks exactly the lane this function resolves
   * from the marker, so the marker is now the STRONGER of the two — it is both what governs and
   * what runs. `workflowSelection` remains what steers a session whose durable dispatch never
   * started (no run, so no marker), and both still feed the capabilities read-out.
   *
   * ## Re-authorized on every read, not trusted
   *
   * `Consultation.metadata` is client-writable at open, so both keys are re-resolved through the
   * tenant-scoped `findPublishedBySlug` and the same `consultationSelectionViolation` palette
   * predicate the gate uses. A forged value can therefore only ever name a workflow the
   * caller was already entitled to select, in their own tenant.
   */
  private async resolveConsultationSelectedLane(tenantId: string, consultationId: string): Promise<RealtimeLane | null> {
    if (!this.consultationRepository) return null;

    try {
      const consultation = await this.consultationRepository.findById(consultationId);
      // A consultation this tenant does not own must never choose this tenant's lane. The
      // repository read is already tenant-scoped in a request context; this is the second,
      // independent check, and it is also what the capabilities read-out turns into a 404.
      if (!consultation || consultation.tenantId !== tenantId) return null;

      const slug =
        readGoverningEngineMarker(consultation.metadata)?.workflowDefinitionSlug ||
        readWorkflowSelectionMarker(consultation.metadata)?.workflowDefinitionSlug;
      if (!slug) return null;

      const definition = await this.workflowDefinitionRepository!.findPublishedBySlug(tenantId, slug);
      if (!definition) {
        this.logger.warn({
          message: 'Consultation names a workflow that is not published for this tenant — falling back to the assignment cascade',
          consultationId,
          workflowDefinitionSlug: slug,
        });
        return null;
      }

      const violation = consultationSelectionViolation(definition);
      if (violation) {
        this.logger.warn({
          message: `Consultation names a workflow that ${violation} — falling back to the assignment cascade`,
          consultationId,
          workflowDefinitionSlug: slug,
        });
        return null;
      }

      const lane = buildRealtimeLane(definition.compiledConfig as never);
      if (!lane) {
        // Published, selectable, and contributes NO realtime node. Distinct from every case
        // above and worth its own line: the tenant authored a graph that governs the durable
        // plane only, and the live plane legitimately falls back.
        this.logger.warn({
          message: 'Consultation-selected workflow contributes no realtime nodes — falling back to the assignment cascade',
          consultationId,
          workflowDefinitionSlug: slug,
        });
        return null;
      }

      this.logger.log({
        message: 'Realtime lane resolved from the workflow THIS consultation selected, ahead of the assignment cascade',
        consultationId,
        workflowDefinitionSlug: slug,
      });
      return lane;
    } catch (error) {
      this.logger.warn({
        message: 'Consultation workflow selection could not be read — falling back to the assignment cascade',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * the read-out's 404 half.
   *
   * `resolveConsultationSelectedLane` is deliberately silent about a missing or foreign
   * consultation (a session must degrade, never fail). The READ-OUT must not be: an admin who
   * asks about a consultation that is not theirs has to be told, and told the same thing whether
   * the id is unknown or belongs to another tenant — 404 either way, so the status code is not an
   * existence oracle over the id space.
   */
  private async assertConsultationReadable(tenantId: string, consultationId: string): Promise<void> {
    if (!this.consultationRepository) return;

    const consultation = await this.consultationRepository.findById(consultationId);
    if (!consultation || consultation.tenantId !== tenantId) {
      throw new NotFoundException(`Consultation ${consultationId} not found`);
    }
  }

  /**
   * item 6 — which realtime capabilities are LIVE for a tenant.
   *
   * ## Why this exists
   *
   * Everything it reports already existed and none of it was readable. The lane source,
   * definition slug/version and per-node enabled state were computed at `start()` and written to
   * ONE log line; there was no API. So activating the runtime (flipping the kill-switch, landing
   * an assignment) produced no observable change an admin could confirm — and the failure mode
   * that matters here is silent: a lane that fell back to `PLATFORM_REALTIME_LANE` still produces
   * a note, so "my published graph governs consultations" and "my published graph governs
   * nothing" look identical from outside.
   *
   * ## It resolves, it does not describe
   *
   * The flag comes from {@link isGraphExecutorEnabled} and the lane from
   * {@link resolveTenantLane} — the SAME two calls `ensureLaneResolved` makes for a real session.
   * Nothing here is restated from a constant or a catalogue, which is what keeps the read-out
   * from drifting into a description of what the runtime is supposed to do.
   *
   * ## Its three answers
   *
   * | State | What it reports |
   * |---|---|
   * | Graph executor OFF | `laneSource: null`, `nodes: []` — there IS no lane; the legacy flush runs |
   * | ON, no resolvable assignment | `platform-default` and the platform lane's own nodes, because those genuinely execute |
   * | ON + assignment | `tenant-graph`, the slug and version, and the tenant's realtime nodes |
   * | ON + a consultation that SELECTED a workflow | `tenant-graph` with `assignmentSource: 'consultation'` — the clinician's own pick, not the tenant default |
   *
   * Tenant-scoped by construction: the caller's tenant is the only one resolved, and the
   * definition lookup is itself tenant-scoped, so a guessed slug cannot cross the boundary.
   *
   * ## — `consultationId`, and why it is not decoration
   *
   * Without it this answers "what would a NEW session for this tenant get". With it, it answers
   * "what would a session for THIS consultation get" — which since can differ, because
   * the clinician selected the workflow at open. A read-out that could only ever report the
   * tenant cascade would report the wrong graph for exactly the consultations someone is most
   * likely to be asking about. An unknown or foreign consultation id is a 404, never a silent
   * fall-through to the cascade: quietly answering the tenant question when the consultation
   * question was asked is how a misconfiguration gets confirmed as healthy.
   */
  async getRealtimeCapabilities(
    tenantId: string,
    departmentId: string | null = null,
    consultationId: string | null = null,
  ): Promise<LiveDocRealtimeCapabilitiesResponse> {
    // Before anything is described, including before the kill-switch answer: the caller asked
    // about a specific consultation, so "that consultation is not yours" is the answer they get.
    if (consultationId) await this.assertConsultationReadable(tenantId, consultationId);

    const graphExecutorEnabled = await this.isGraphExecutorEnabled(tenantId);

    if (!graphExecutorEnabled) {
      return {
        tenantId,
        departmentId,
        consultationId,
        graphExecutorEnabled: false,
        laneSource: null,
        definitionSlug: null,
        definitionVersionNumber: null,
        assignmentSource: 'platform-default',
        nodes: [],
      };
    }

    const { lane: tenantLane, assignmentSource } = await this.resolveTenantLane(tenantId, departmentId, consultationId ?? undefined);
    const lane = tenantLane ?? PLATFORM_REALTIME_LANE;
    // TASK-930 (G-1) — the same resolution the lane makes at run time, so `canonicalType` names
    // what a node WILL run rather than the TEXT_GENERATION fallback every slug-form ref reported.
    const agentTasks = await this.resolveLaneAgentTasks(lane, tenantId);

    return {
      tenantId,
      departmentId,
      consultationId,
      graphExecutorEnabled: true,
      laneSource: lane.source,
      definitionSlug: lane.definitionSlug,
      definitionVersionNumber: lane.definitionVersionNumber,
      assignmentSource,
      nodes: lane.stages.flatMap((stage) =>
        stage.nodes.map((node) => ({
          nodeId: node.nodeId,
          type: node.type,
          canonicalType: realtimeCapabilityOf(node.type, node.config, (slug) => agentTasks.get(slug)) ?? node.type,
          stageIndex: stage.stageIndex,
          enabled: node.enabled,
          togglable: realtimeNodeIsTogglable(node.type),
          onError: node.onError,
          timeoutMs: node.timeoutMs,
          maxAttempts: node.maxAttempts,
        })),
      ),
    };
  }

  /** Per-section store, constructed on first use (its repository is optional). */
  private sections(): DocumentSectionStore {
    this.sectionStore ??= new DocumentSectionStore(this.documentSectionRepository, this.secretsService);
    return this.sectionStore;
  }

  /**
   * The encounter the session's agent is frozen for: the substrate read's, so resolving the agent
   * costs no extra row read when the gate is running.
   */
  private async agentEncounterSeq(session: LiveSession): Promise<number | null> {
    if (session.substratePromise) await session.substratePromise;
    return this.sessionEncounterSeq(session);
  }

  /**
   * The frozen snapshot as mirrored in Redis, or null (absent / unusable / outage / frozen for
   * another encounter). A mirror without an encounter stamp predates the stamp and is adopted.
   */
  private async readStoredAgentSnapshot(consultationId: string, encounterSeq: number | null = null): Promise<FrozenLiveAgentSnapshot | null> {
    try {
      const raw = await this.cacheService.get(this.agentKey(consultationId));
      if (!raw) return null;
      const parsed = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as FrozenLiveAgentSnapshot;
      // Guard against a truncated/legacy blob: the prompt bytes are what the
      // whole freeze exists to preserve, so anything without them is discarded
      // and we resolve fresh rather than serving an empty prompt.
      if (!parsed || typeof parsed.stableUserPrefix !== 'string' || typeof parsed.systemPrompt !== 'string') return null;
      if (encounterSeq !== null && typeof parsed.encounterSeq === 'number' && parsed.encounterSeq !== encounterSeq) return null;
      return { ...parsed, toolPlan: parsed.toolPlan ?? DEFAULT_LIVE_TOOL_PLAN };
    } catch (error) {
      this.logger.warn({
        message: 'Failed to read the stored live-agent snapshot — resolving fresh',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Mirror the frozen snapshot to Redis with the OWNER-LOCK TTL, refreshed by
   * the same fenced renewal loop — so a live session's pin can never expire
   * mid-session while the session itself is still owned.
   */
  private async storeAgentSnapshot(consultationId: string, snapshot: FrozenLiveAgentSnapshot, encounterSeq: number | null = null): Promise<void> {
    try {
      const stamped = encounterSeq === null ? snapshot : { ...snapshot, encounterSeq };
      await this.cacheService.setex(this.agentKey(consultationId), this.LOCK_TTL, JSON.stringify(stamped));
    } catch (error) {
      // Non-fatal: the session keeps its in-memory freeze; only cross-instance
      // adoption degrades to a fresh (identical, because version-pinned) resolve.
      this.logger.warn({
        message: 'Failed to mirror the frozen live-agent snapshot to Redis',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The lineage block previously stamped onto the durable LIVE_SOAP_SNAPSHOT row, or null — also
   * when that row belongs to another encounter (an unstamped row is encounter 1).
   */
  private async readDurableAgentLineage(consultationId: string, encounterSeq: number | null = null): Promise<PersistedLiveAgentLineage | null> {
    try {
      const row = await this.findLiveSnapshotRow(consultationId);
      if (row && encounterSeq !== null && (row.encounterSeq ?? 1) !== encounterSeq) return null;
      const agent = (row?.metaData as { agent?: PersistedLiveAgentLineage } | undefined)?.agent;
      if (!agent || !agent.promptTemplateId || agent.promptVersionNumber === null || agent.promptVersionNumber === undefined) return null;
      return agent;
    } catch {
      return null;
    }
  }

  /** The lineage subset of a snapshot — what is persisted, without duplicating prompt bytes. */
  private agentLineage(snapshot: FrozenLiveAgentSnapshot): PersistedLiveAgentLineage {
    return {
      agentId: snapshot.agentId,
      agentName: snapshot.agentName,
      promptTemplateId: snapshot.promptTemplateId,
      promptVersionNumber: snapshot.promptVersionNumber,
      resolvedFrom: snapshot.resolvedFrom,
      frozenAt: snapshot.frozenAt,
    };
  }

  /**
   * Stop watching. Resilient + cross-instance correct: when this
   * instance owns the session it closes on the last good note (TASK-1063 1a — no generation at
   * stop), optionally persists it,
   * and tears down locally; regardless of ownership it then signals the owner via
   * the control channel, releases the single-owner lock, and publishes the terminal
   * `closed` marker — so a `stop` routed to a non-owner instance still ends the
   * stream and frees the lock.
   *
   * ## What this does NOT do, in any mode
   *
   * It runs no note or summary FINALIZATION. Finalization of a governed consultation belongs to
   * the durable run's endpoint stage (`livedoc.stop` → `session.timeout` →
   * `harness.finalize` → `summary.finalize`), and `livedoc.stop` is that stage's FIRST action —
   * it calls this method. So there is no legacy finalization branch here to gate on the mode;
   * there never was one.
   *
   * What it does do, in every mode, is persist the last good note as the `LIVE_SOAP_SNAPSHOT`
   * (`persistDurableSnapshot`). That row is the durable engine's INPUT, not a competing draft:
   * `harness.finalize` reads it as `preSummaryText` (`harness-internal.service.ts`
   * `loadLiveSoapSnapshot`), while the durable draft is a `RAW_SUMMARY` marked `HARNESS_DRAFT`.
   * Suppressing it for a governed consultation would delete the warm start the finalizer is
   * asking for, so `persistSnapshot` is honoured exactly as before. It runs NO generation
   * (TASK-1063 1a): the transcript after the last flush is the finalizer's, not the live lane's.
   *
   * ## One stop at a time
   *
   * Single-flight per consultation: a stop that arrives while one is running (a client retry
   * against the now-fast `recording/stop`, the shutdown hook, the loop's `livedoc.stop`) JOINS it
   * and resolves or rejects with it. Two stops over one session would race each other's snapshot
   * and handoff writes. The first caller's options win.
   */
  stop(consultationId: string, opts?: { persistSnapshot?: boolean }): Promise<LiveSummaryEventDto | null> {
    const inFlight = this.stopsInFlight.get(consultationId);
    if (inFlight) {
      this.logger.log({ message: 'Live documentation stop already running — joining it', consultationId });
      return inFlight;
    }
    // Only a stop that owns the session writes the handoff, so only it clears the pending marker;
    // cleared on failure too, so the durable run reads the honest empty instead of waiting.
    const owned = this.sessions.has(consultationId);
    const work = owned ? this.runStop(consultationId, opts) : this.runUnownedStop(consultationId, opts);
    const run: Promise<LiveSummaryEventDto | null> = work.finally(async () => {
      if (owned) await this.clearHandoffPending(consultationId);
      if (this.stopsInFlight.get(consultationId) === run) this.stopsInFlight.delete(consultationId);
    });
    this.stopsInFlight.set(consultationId, run);
    return run;
  }

  /**
   * Resolves once no stop is running for this consultation; never rejects. A resumed recording
   * waits on it: the running stop ends by tearing the session down and publishing `closed`, which
   * must not take the resumed recording's session with it.
   */
  async whenStopped(consultationId: string): Promise<void> {
    const inFlight = this.stopsInFlight.get(consultationId);
    if (!inFlight) return;
    this.logger.log({ message: 'Live documentation start waits for the running stop to finish', consultationId });
    await inFlight.catch(() => undefined);
  }

  /**
   * Mark this consultation's live handoff PENDING, before the consultation leaves RECORDING.
   *
   * `recording/stop` now persists DRAINING first and drains in the background. The durable run
   * polls {@link readLiveHandoff} from consultation open, and it reads DRAINING without a record as
   * "ended with nothing" — so a poll landing inside the drain would finalize the note with nothing
   * bound. The marker makes that window read "not yet" instead. `stop()` clears it once the handoff
   * is written, or once the drain fails, and its TTL bounds a drain whose process died.
   *
   * Written when THIS instance holds the live session, or when ANOTHER live instance is registered
   * as its owner — that owner performs the forwarded stop and writes the record
   * ({@link runUnownedStop}); if it never answers, the forwarding instance clears the marker. With
   * no owner anywhere nothing will write a record, so nothing is marked. Best-effort — a failed write
   * costs exactly the old race, never the stop.
   */
  async markHandoffPending(consultationId: string): Promise<void> {
    if (!this.sessions.has(consultationId)) {
      const owner = await this.readOwner(consultationId);
      if (!owner || owner.instanceId === this.instanceId) return;
    }
    try {
      await this.cacheService.setex(this.handoffPendingKey(consultationId), this.HANDOFF_PENDING_TTL, new Date().toISOString());
    } catch (error) {
      this.logger.warn({
        message: 'Live handoff could not be marked pending — a durable-run poll during the stop drain may read "ended with nothing"',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * A stop on an instance that holds no session for the consultation.
   *
   * The session — and with it everything the handoff is made of — lives in the memory of the
   * instance that started it. When another live instance is registered as its owner, the stop is
   * FORWARDED there and performed in full by the owner (snapshot, handoff record, `closed`), and
   * this instance adds nothing of its own: an empty terminal frame from here would overtake the
   * owner's last good note. When the owner never answers (its pod is gone) this instance stops as
   * before and clears the pending marker it set, so the durable read rebuilds the handoff from
   * durable state ({@link readLiveHandoff}) instead of waiting for a record nobody will write.
   */
  private async runUnownedStop(consultationId: string, opts?: { persistSnapshot?: boolean }): Promise<LiveSummaryEventDto | null> {
    const owner = await this.readOwner(consultationId);
    if (!owner || owner.instanceId === this.instanceId) return this.runStop(consultationId, opts);

    if (await this.forwardStopToOwner(consultationId, owner, opts)) {
      this.logger.log({ message: 'Live documentation stop performed by the owning instance', consultationId, ownerPodId: owner.podId });
      return null;
    }
    this.logger.warn({
      message:
        'The owning instance did not perform a forwarded live-documentation stop — stopping here; the handoff is rebuilt from durable state when read',
      consultationId,
      ownerPodId: owner.podId,
    });
    try {
      return await this.runStop(consultationId, opts);
    } finally {
      await this.clearHandoffPending(consultationId);
    }
  }

  /**
   * Ask the owning instance to stop, and wait (bounded) for its answer. `true` only when the owner
   * reports it performed the stop; every other outcome — no reply channel, no answer in
   * {@link FORWARD_STOP_TIMEOUT_MS}, an owner that no longer holds the session or whose stop failed —
   * is `false`, and the caller stops here instead.
   */
  private forwardStopToOwner(consultationId: string, owner: LiveSessionOwnerRecord, opts?: { persistSnapshot?: boolean }): Promise<boolean> {
    return this.requestOwner(
      consultationId,
      owner,
      { type: 'stop.request', ...(opts?.persistSnapshot !== undefined ? { persistSnapshot: opts.persistSnapshot } : {}) },
      this.FORWARD_STOP_TIMEOUT_MS,
    );
  }

  /**
   * Send one request to the owning instance over the consultation's control channel and wait, at
   * most `timeoutMs`, for its answer on a per-request reply channel. `true` only when the owner
   * answers `ok`; no reply channel, no answer, or `ok: false` is `false`.
   */
  private async requestOwner(
    consultationId: string,
    owner: LiveSessionOwnerRecord,
    body: Pick<ForwardedOwnerRequest, 'type' | 'persistSnapshot' | 'sessionId' | 'captureGroup'>,
    timeoutMs: number,
  ): Promise<boolean> {
    const requestId = randomUUID();
    const replyChannel = `${this.OWNER_REPLY_PREFIX}${requestId}`;
    let reply$: Observable<string> | null = null;
    try {
      reply$ = await this.redisSubscriber.subscribeToChannel(replyChannel, { ifDisconnected: 'complete' });
    } catch (error) {
      this.logger.warn({
        message: 'Could not subscribe for a reply from the owning live-documentation instance',
        consultationId,
        requestType: body.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!reply$) return false;
    const replies = reply$;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const holder: { subscription?: Subscription } = {};
      const done = (performed: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        holder.subscription?.unsubscribe();
        resolve(performed);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      holder.subscription = replies.subscribe({
        next: (raw: string) => {
          try {
            const message = JSON.parse(raw) as { type?: string; requestId?: string; ok?: boolean };
            if (message?.type === 'owner.reply' && message.requestId === requestId) done(message.ok === true);
          } catch {
            // swallow-ok: an unparseable frame on a per-request reply channel is not an answer; the timeout still bounds the wait
          }
        },
        error: () => done(false),
        // A subscriber that is not connected completes at once: nobody can answer us.
        complete: () => done(false),
      });
      if (settled) return;
      const request: ForwardedOwnerRequest = { ...body, requestId, replyChannel, targetInstanceId: owner.instanceId };
      void this.safeChannelPublish(this.controlChannel(consultationId), JSON.stringify(request));
    });
  }

  /** A request addressed to THIS instance, with a reply channel it may answer on — or `null`. */
  private acceptOwnerRequest(request: Partial<ForwardedOwnerRequest>): { requestId: string; replyChannel: string } | null {
    if (typeof request.requestId !== 'string' || typeof request.replyChannel !== 'string') return null;
    if (!request.replyChannel.startsWith(this.OWNER_REPLY_PREFIX)) return null;
    if (request.targetInstanceId && request.targetInstanceId !== this.instanceId) return null;
    return { requestId: request.requestId, replyChannel: request.replyChannel };
  }

  private async replyToOwnerRequest(accepted: { requestId: string; replyChannel: string }, ok: boolean): Promise<void> {
    await this.safeChannelPublish(accepted.replyChannel, JSON.stringify({ type: 'owner.reply', requestId: accepted.requestId, ok }));
  }

  /**
   * The owner's half of a forwarded stop: perform the whole stop locally, in the session's tenant,
   * then answer on the requester's reply channel. Always answers — `ok: false` when this instance no
   * longer holds the session or the stop failed, so the requester falls back at once rather than at
   * its timeout.
   */
  private async serveForwardedStop(consultationId: string, request: Partial<ForwardedOwnerRequest>): Promise<void> {
    const accepted = this.acceptOwnerRequest(request);
    if (!accepted) return;
    const session = this.sessions.get(consultationId);
    let ok = false;
    if (session) {
      try {
        const opts = typeof request.persistSnapshot === 'boolean' ? { persistSnapshot: request.persistSnapshot } : undefined;
        await this.inTenantContext(session.tenantId, () => this.stop(consultationId, opts));
        ok = true;
      } catch (error) {
        this.logger.warn({
          message: 'Forwarded live-documentation stop failed on the owning instance',
          consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.replyToOwnerRequest(accepted, ok);
  }

  /**
   * The owner's half of a forwarded start: re-bind this instance's session to the STT session the
   * start named, keeping everything the session accumulated. No supersede announcement — the instance
   * that received the start had no session, so the lifecycle already superseded the previous STT
   * session by its durable binding (one announcement, never two). `ok: false` when this instance no
   * longer holds the session (or is stopping it), so the requester takes ownership at once.
   */
  private async serveForwardedStart(consultationId: string, request: Partial<ForwardedOwnerRequest>): Promise<void> {
    const accepted = this.acceptOwnerRequest(request);
    if (!accepted) return;
    const session = this.sessions.get(consultationId);
    const ok = !!session && !session.stopping && !this.stopsInFlight.has(consultationId);
    // TASK-1100 L7b — a forwarded start that bound a capture group re-binds the whole group (no
    // announcement: the receiving instance's lifecycle already superseded by the durable binding).
    const forwardedGroup = validCaptureGroup(request.captureGroup);
    if (ok && forwardedGroup) {
      this.bindCaptureGroup(session, forwardedGroup, { announce: false });
      await this.registerOwner(session);
    } else if (ok && typeof request.sessionId === 'string' && session.captureGroup?.taps.has(request.sessionId)) {
      // TASK-1100 review A — an ungrouped start naming an attached member keeps the group (and its siblings).
    } else if (ok && typeof request.sessionId === 'string' && request.sessionId.length > 0 && session.captureGroup) {
      this.unbindCaptureGroup(session, { release: true });
      session.sessionId = undefined;
      this.attachSttStream(session, request.sessionId);
      await this.registerOwner(session);
    } else if (ok && typeof request.sessionId === 'string' && request.sessionId.length > 0 && request.sessionId !== session.sessionId) {
      this.logger.log({
        message: 'Re-binding the live session to the STT session a start on another instance named',
        consultationId,
        previousSttSessionId: session.sessionId ?? null,
        sttSessionId: request.sessionId,
      });
      this.attachSttStream(session, request.sessionId);
      await this.registerOwner(session);
    }
    await this.replyToOwnerRequest(accepted, ok);
  }

  /** Run `work` with `tenantId` in CLS when a CLS service is wired (a pub/sub callback has no request context). */
  private inTenantContext<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    const cls = this.cls;
    if (!cls || typeof cls.run !== 'function') return work();
    return cls.run(() => {
      cls.set('tenantId', tenantId);
      return work();
    });
  }

  private async runStop(consultationId: string, opts?: { persistSnapshot?: boolean }): Promise<LiveSummaryEventDto | null> {
    const session = this.sessions.get(consultationId);
    let finalPayload: LiveSummaryEventDto | null = null;
    const stopStartedAt = Date.now();
    let closingEntities: LiveSummaryEntityDto[] | undefined;

    if (session) {
      // TASK-1022 (D-FLUSH) — fence the session first and cancel the pending timers. Replay1020 run3:
      // a coalesced re-run scheduled by a superseded generation claimed a newer generation 8 s after
      // stop. With the fence nothing can claim a generation after this point (TASK-1063 1a).
      session.stopping = true;
      session.coalescedFlush = false;
      // TASK-1100 L7b — the capture group's held finals join the transcript before its tail is read
      // (the fence above keeps them from starting a generation).
      this.releaseCaptureSegments(session, true);
      this.clearTimer(session);
      if (session.throttleTimer) {
        clearTimeout(session.throttleTimer);
        session.throttleTimer = undefined;
      }
      // TASK-1063 1a (owner decision 2026-10-11) — NO live generation at stop. The forced flush that
      // used to drain the backlog here reached the shared live lane for every stopping consultation
      // at once (TASK-1062 AC4, ×3: 2 of 3 waited ~31 s on the 2-slot lane, then 503
      // `CONCURRENCY_LIMIT`), and bought nothing: finalization runs right after stop and writes the
      // note from the transcript record (TASK-1045 note plan), not from the live text. So the stop
      // supersedes a generation still in flight — its slot is freed now, and its late answer is
      // dropped as stale — and closes on the LAST GOOD note. The transcript tail's NOTE is the
      // finalizer's; its ENTITIES are extracted below (owner amendment: NER only, never a generation).
      //
      // TASK-1079 r12 lane L — the superseded turn's late answer leaves through `dropStale`, which logs
      // nothing; e2e rounds 10, 12a and 12b each closed on an EMPTY live note this way (the only turn
      // was still in its TEXT call at stop) with no line saying the turn ever ran. Say it here, once.
      if (session.inFlight) {
        this.logger.warn({
          message: 'Live turn still in flight at stop — superseded; the live note closes on the last good note',
          consultationId,
          // PHI-safe: an age, counters and a flag — never the note or the transcript.
          inFlightMs: session.generationClaimedAt === undefined ? null : Date.now() - session.generationClaimedAt,
          hasLiveNote: (session.lastPayload?.sections.length ?? 0) > 0 || !!session.lastPayload?.runningSummary?.trim(),
          flushCount: session.flushCount,
          generation: session.generation,
        });
      }
      session.generation += 1;
      session.abortController?.abort();
      finalPayload = session.lastPayload ?? null;
      // One bounded extraction call over the transcript tail no flush consumed, so the closing
      // snapshot carries the entities of what was said after the last flush.
      const tailEntities = await this.extractStopTailEntities(session);
      if (tailEntities.length > 0) {
        closingEntities = this.publishableEntities(
          [...(finalPayload?.entities ?? []), ...tailEntities],
          finalPayload?.runningSummary ?? '',
          true,
          await this.entityHygieneFor(session),
        );
        if (finalPayload) finalPayload = { ...finalPayload, entities: closingEntities };
      }

      // Finalize the durable snapshot: opt-in via `persistSnapshot`, or simply close
      // out the live row if periodic snapshots already created one this session.
      if ((opts?.persistSnapshot || session.snapshotId) && finalPayload?.runningSummary?.trim()) {
        await this.persistDurableSnapshot(session, finalPayload, { force: true });
        // TASK-999 (D-2(c)) — and the entities that are still unwritten. Periodic snapshots are
        // THROTTLED, so a short consultation can reach `stop` having never had a snapshot row
        // to hang entities off; this is the tick that always has one. Already-written mentions
        // are skipped by the session's own key set, so this is a catch-up, not a re-write.
        await this.persistFlushEntities(session, finalPayload);
      }

      // TASK-932 R-16a — HAND OFF to the durable lane, before the session is torn down and
      // while its accumulated node outputs still exist. This is what unblocks `n_finalize`:
      // until it is written the interpreter's poll answers `ended: false` and it keeps waiting,
      // which is the correct reading of "the clinician has not stopped yet".
      await this.persistLiveHandoff(session);

      this.teardownLocal(session);

      // TASK-1059 RC-7 — the terminal `closed` must not overtake the warm start. Every SDK and the
      // ALaaS broker stop reading at `closed`; a pre-summary that settles after it is never shown
      // (TASK-1058: generated and persisted 67 s after `closed`). So wait, bounded, for the `onStart`
      // nodes — the warm start publishes its own `presummary` event when it settles, which then
      // precedes `closed` on the channel. Chosen over carrying the pre-summary IN the closing
      // snapshot because that alone cannot deliver one that does not exist yet at stop time, which is
      // the case that was observed. Before `clearPreSummary` below, so the replay key it writes is
      // cleared with the session as before.
      await this.awaitOnStartSettled(session, stopStartedAt);
    }

    // Drop this session from the admin live view (stats key +
    // active-set member). When stop is routed to a non-owner instance the
    // tenant is unknown here, so we can only delete the consultation-keyed stats
    // snapshot; the orphaned active-set member self-heals on the next
    // `getActiveSessions` read and via the set's TTL.
    await this.clearStats(consultationId, session?.tenantId);
    // …and the pre-summary replay key with it. It carries the 1h `SNAPSHOT_TTL` so a late joiner
    // of a LIVE session sees the warm start it missed; left behind, a consultation reopened
    // inside that hour replays the PREVIOUS session's material to its next late joiner. Runs on
    // the non-owner path too, for the same reason `clearStats` does. The whole-document `:last`
    // key deliberately survives: its final write is the terminal `closed: true` payload below,
    // which is exactly what a late joiner of a finished consultation should see.
    await this.clearPreSummary(consultationId);

    // Tell the (possibly remote) owner to tear down, BEFORE the terminal marker so SSE
    // clients see `closed` last. Lock release is FENCED (C5-06): a stop routed to a
    // non-owner never nukes the real owner's lock. When we owned the session,
    // `teardownLocal` above already released it — so only the no-local-session path
    // needs a release here, to self-heal an orphaned lock we happen to own (the real
    // owner, if remote, frees its own via the control `stop`). Avoids the double
    // release.
    await this.safeChannelPublish(this.controlChannel(consultationId), JSON.stringify({ type: 'stop', ts: new Date().toISOString() }));
    if (!session) {
      await this.releaseOwnership(consultationId);
    }

    // TASK-1063 1a — a STRICTLY newer clock on the terminal: the last good note was already published
    // with its own `updatedAt`, and a late joiner replayed that note de-duplicates anything at the same
    // or an older one (`isDuplicateOfLiveSummarySnapshot`) — a terminal so dropped leaves its stream open.
    const lastUpdatedMs = Date.parse(finalPayload?.updatedAt ?? '');
    const closed: LiveSummaryEventDto = {
      ...(finalPayload ?? this.emptyPayload(consultationId)),
      ...(closingEntities ? { entities: closingEntities } : {}),
      updatedAt: new Date(Number.isNaN(lastUpdatedMs) ? Date.now() : Math.max(Date.now(), lastUpdatedMs + 1)).toISOString(),
      closed: true,
    };
    await this.safePublish(consultationId, closed);

    this.logger.log({ message: 'Live documentation session stopped', consultationId, owned: !!session });
    return finalPayload;
  }

  /**
   * TASK-1059 RC-7 — resolve once the session's `onStart` nodes settled, or once
   * {@link ON_START_SETTLE_MS} has passed since the stop began, whichever is first. Never rejects
   * (`runOnStartNodes` never throws; the catch is belt and braces).
   */
  private async awaitOnStartSettled(session: LiveSession, stopStartedAt: number): Promise<void> {
    const pending = session.onStartPromise;
    if (!pending) return;
    const remainingMs = Math.max(0, stopStartedAt + this.ON_START_SETTLE_MS - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      pending.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), remainingMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!settled) {
      this.logger.warn({
        message: 'Warm start still running at stop — publishing the terminal snapshot without waiting further',
        consultationId: session.consultationId,
        waitedMs: Date.now() - stopStartedAt,
      });
    }
  }

  // ------------------------------------------------------------------
  // Ingestion + debounce
  // ------------------------------------------------------------------

  /** Fold a transcript segment into the running state; flush on threshold/idle. */
  ingestSegment(consultationId: string, segment: LiveTranscriptSegment): void {
    const session = this.sessions.get(consultationId);
    if (!session) return;
    if (!segment.isFinal) return; // only final segments contribute to the running summary

    const text = segment.text?.trim();
    if (!text) return;

    // TASK-1076 item a — a replayed final (same STT session, same utterance, same words) is already in
    // the transcript; appending it again made the next turn re-write that passage into the note.
    if (segment.utteranceIndex !== undefined) {
      // TASK-1100 L7b — a group member's final is keyed by ITS session (members share utterance indexes).
      const keySession = segment.captureGroupId ? segment.sttSessionId : session.sessionId;
      const key = `${keySession ?? ''}|${segment.resultType ?? 'segment'}|${segment.utteranceIndex}|${text}`;
      const seen = (session.ingestedFinalKeys ??= new Set());
      if (seen.has(key)) return;
      seen.add(key);
    }

    // F-28: defensive caps — refuse to grow the buffer past the hard cap
    // (protects process memory on a pathological/runaway session).
    if (session.transcriptParts.length >= TRANSCRIPT_PARTS_HARD_CAP) {
      if (!session.transcriptPartsCapLogged) {
        session.transcriptPartsCapLogged = true;
        this.logger.error({
          message: 'transcriptParts hard cap reached — refusing further finals',
          consultationId,
          transcriptPartsCount: session.transcriptParts.length,
          cap: TRANSCRIPT_PARTS_HARD_CAP,
        });
      }
      return;
    }

    session.transcriptParts.push(text);
    // Index-aligned with the push above — the invariant `transcriptSegments` documents. `text` is
    // the TRIMMED text, which is what the transcript is joined from and therefore what any offset
    // computed later has to be measured against; storing `segment.text` raw here would make every
    // `charStart` off by the leading whitespace.
    session.transcriptSegments.push({ ...segment, text, receivedAtMs: segment.receivedAtMs ?? Date.now() });

    if (session.transcriptParts.length > TRANSCRIPT_PARTS_WARN_THRESHOLD && !session.transcriptPartsWarned) {
      session.transcriptPartsWarned = true;
      this.logger.warn({
        message: 'transcriptParts exceeded warn threshold — pathological session?',
        consultationId,
        transcriptPartsCount: session.transcriptParts.length,
        warnThreshold: TRANSCRIPT_PARTS_WARN_THRESHOLD,
      });
    }

    session.pendingSegments += 1;
    session.segmentCounter += 1;
    session.lastSegmentId = segment.segmentId ?? `seg-${session.segmentCounter}`;

    if (session.pendingSegments >= this.lastAgenticContext.segmentThreshold) {
      this.clearTimer(session);
      void this.flush(consultationId);
    } else {
      this.scheduleFlush(session);
    }
  }

  /**
   * Context-add reaction: a note/lab/file added mid-visit nudges the running
   * summary so the next snapshot reflects it.
   */
  @OnEvent(ConsultationPipelineEvent.ContextAdded)
  handleContextAdded(payload: ContextAddedPayload): void {
    // Explicit kind filter: the ContextAdded gate now also fires
    // for TRANSCRIPT/STRUCTURED, which this consumer was never written for.
    if (!LIVE_DOC_CONTEXT_TYPES.has(payload.contextType)) return;

    const session = this.sessions.get(payload.consultationId);
    if (!session) return;

    const label = payload.subType ? `[${payload.subType}] ` : '';
    const note = (payload.contentPreview ?? '').trim();
    const text = note ? `${label}${note}` : `${label}${payload.contextType} added`;

    // UPSERT by contextItemId: the OCR enrichment processor re-emits
    // ContextAdded for the SAME contextItemId once it has extracted text. Update the
    // existing note in place (preserving insertion order) instead of appending a
    // duplicate, so one attachment yields exactly one running-summary note.
    const existing = session.contextNotes.find((n) => n.contextItemId === payload.contextItemId);
    if (existing) {
      existing.text = text;
    } else {
      session.contextNotes.push({ contextItemId: payload.contextItemId, text, contextType: payload.contextType });
    }
    this.scheduleFlush(session);
  }

  /**
   * Context-remove reaction: a note/lab/file soft-deleted
   * mid-visit is dropped from the running summary's notes by `contextItemId`, so
   * the next flush no longer re-injects it. No-op when the session or the note
   * isn't tracked; only schedules a flush when an entry was actually removed.
   */
  @OnEvent(ConsultationPipelineEvent.ContextRemoved)
  handleContextRemoved(payload: ContextRemovedPayload): void {
    const session = this.sessions.get(payload.consultationId);
    if (!session) return;

    const before = session.contextNotes.length;
    session.contextNotes = session.contextNotes.filter((n) => n.contextItemId !== payload.contextItemId);
    if (session.contextNotes.length !== before) {
      this.scheduleFlush(session);
    }
  }

  // ------------------------------------------------------------------
  // Flush — TEXT + NLP aggregation, publish
  // ------------------------------------------------------------------

  /**
   * TASK-891 B3 — the SINGLE-FLIGHT gate in front of {@link runFlush}.
   *
   * ## The starvation this closes
   *
   * `runFlush` claims a new generation and aborts the previous one on every entry, and
   * the min-interval throttle measures from the previous flush's START. A realtime SOAP
   * generation takes 14 s idle and 20–52 s under load against a 4 s interval, so every
   * transcript delta superseded a generation that was still running. Measured on
   * `hope-v2-dev`: 55 generations in 10½ minutes, **53 dropped as stale, 2 completed**,
   * and `DocumentSection` empty cluster-wide. The engine was busy continuously and
   * produced nothing.
   *
   * ## The rule
   *
   * ONE generation in flight per session. A flush requested while one is running records
   * a coalesce and returns the note the clinician is already reading; the trailing re-run
   * is scheduled when the in-flight generation completes, so the newer transcript is
   * folded into the NEXT generation rather than starting a competing one. **A slow model
   * degrades the cadence, never the output.**
   *
   * `force` deliberately bypasses the gate: an explicit caller wants a generation now, so it
   * supersedes. That is the genuine supersession `isStale()` exists for. (`stop()` no longer
   * forces one — TASK-1063 1a.)
   */
  async flush(consultationId: string, opts?: { force?: boolean }): Promise<LiveSummaryEventDto | null> {
    const session = this.sessions.get(consultationId);
    if (!session) return null;

    if (opts?.force) return this.runFlush(consultationId, opts);

    // TASK-1022 (D-FLUSH) / TASK-1063 1a — once `stop()` began, no timer or ingest-triggered flush
    // may claim a generation: the live lane makes no TEXT call after stop.
    if (session.stopping) return session.lastPayload ?? null;

    if (session.inFlight) {
      session.coalescedFlush = true;
      // The last published note, not null: this is a caller asking for the current
      // state while a fresher one is being produced, which is exactly what it holds.
      return session.lastPayload ?? null;
    }

    session.inFlight = true;
    // Only a flush that CLAIMED a generation stamps the floor below. One the min-interval throttle
    // deferred (or one with nothing to send) did no work: stamping it pushed the window forward, so
    // the deferred re-run found it closed again when it fired, re-deferred and re-stamped — a timer
    // loop that never reached the model and froze the live draft on its first note.
    const generationBefore = session.generation;
    let result: LiveSummaryEventDto | null = null;
    try {
      result = await this.runFlush(consultationId, opts);
      return result;
    } finally {
      session.inFlight = false;
      // TASK-1000 — the min-interval floor is stamped HERE, on completion, which is what makes
      // it an END-to-start floor (see the long note at the gate in `runFlush`). In the `finally`
      // so every exit that claimed a generation stamps: a thrown generation, a stale drop and a published note all cost the
      // model the same time, and only one of them used to reset the window.
      //
      // BEFORE `scheduleThrottledFlush` below, which reads `lastFlushAt` to compute its delay —
      // stamping after it would schedule the coalesced re-run against the previous window and
      // fire it immediately, reinstating exactly the back-to-back cadence this fixes.
      if (session.generation !== generationBefore) session.lastFlushAt = Date.now();
      // TASK-1079 r9 lane V (c) — a turn that claimed a generation and failed on an OUTAGE (TEXT
      // unreachable / 5xx, a timeout, …) re-runs itself at the floor with the same transcript (the
      // cursor did not advance). Without it the next turn waited for new speech, and e2e r9's
      // encounter 1 — refused while TEXT's pool was down — never got a live note before stop.
      const retryFailedTurn =
        session.generation !== generationBefore && result?.flushFailed === true && TRANSIENT_LIVE_DEGRADE_CODES.has(result.degradeReason ?? '');
      if (session.coalescedFlush || retryFailedTurn) {
        // A re-run with no new speech behind it waits at least the retry floor, so an outage is never
        // polled faster than that whatever the min-interval is set to.
        const floorMs = retryFailedTurn && !session.coalescedFlush ? this.failedTurnRetryFloorMs : 0;
        session.coalescedFlush = false;
        // TASK-1022 (D-FLUSH) — never schedule the trailing re-run into a stopping session: no
        // generation runs after stop (TASK-1063 1a), and this timer was what superseded the stop.
        // Only for a session that still exists: a `stop()` racing the completion must
        // not leave a timer behind.
        if (this.sessions.get(consultationId) === session && !session.stopping) this.scheduleThrottledFlush(session, floorMs);
      }
    }
  }

  /**
   * Recompute the running summary + entities and publish them. Reached through the
   * single-flight gate above; a `force` caller bypasses it.
   *
   * `force` bypasses the min-interval throttle.
   * Overlapping flushes are made safe by a per-session generation id: a newer flush
   * aborts the prior in-flight TEXT/NLP call and only the latest generation may
   * publish, advance the incremental cursor, or persist.
   */
  /**
   * Seed `session.lastPayload` from the PERSISTED `DocumentSection` rows, once per session.
   *
   * `lastPayload` lives only in this process's `LiveSession`: `stop()` deletes the session, a lost
   * owner lock tears it down, and a pod restart or ownership handoff builds a fresh one. The next
   * flush then saw an EMPTY prior note and `buildTextUserPrompt` switched to its FIRST-TURN
   * instruction — so a second recording segment, or a reconnect after a restart, silently RESTARTED
   * the case note instead of continuing it. Nothing read the persisted note back:
   * `findLiveSnapshotRow` deliberately touches only `_metadata`.
   *
   * The rows are the right source rather than the durable snapshot blob, because they are what the
   * turn contract folds onto AND they carry the clinician's CONFIRMED text.
   *
   * Never throws and never rejects: this is on the live flush path, and a failed resume must degrade
   * to the previous behaviour (a fresh note) rather than fail the flush.
   */
  /**
   * TASK-1059 C-0 — extend the session's judge chunks over `transcriptParts[.., upTo)`. A part joins
   * the open chunk; the chunk seals once it holds {@link LIVE_JUDGE_CHUNK_MIN_CHARS}. Boundaries are
   * decided when a part is first covered and never move (a later in-place blanking by the guardrail
   * exclusion changes a chunk's text, once, but not where any chunk starts).
   */
  private extendJudgeChunks(session: LiveSession, upTo: number): LiveJudgeChunk[] {
    const chunks = (session.judgeChunks ??= []);
    let open = chunks[chunks.length - 1];
    for (let i = open?.end ?? 0; i < upTo; i++) {
      if (!open || open.sealed) {
        open = { start: i, end: i, chars: 0, sealed: false };
        chunks.push(open);
      }
      open.chars += (open.end > open.start ? 1 : 0) + (session.transcriptParts[i] ?? '').length;
      open.end = i + 1;
      if (open.chars >= LIVE_JUDGE_CHUNK_MIN_CHARS) open.sealed = true;
    }
    return chunks;
  }

  /**
   * TASK-1059 C-0 (OD-5 / OD-8 / OD-9) — judge this flush's narrative context and say what to compose.
   *
   * Items, each with a STABLE id: the transcript chunks overlapping the flush's window
   * (`transcript:<first part index>`, the whole chunk's text), every live-folded note (its context item
   * id; `attachment_text` for an attachment, `case_note` otherwise), the client's previous visits and
   * the same-day prequel (`prior_visit`). Never vitals or lab results — typed fields (OD-8).
   *
   * `refused` (nothing in scope) and a failed judge both BLOCK the generation: the first with the code
   * TEXT's 422 `CONTENT_BLOCKED_NOT_MEDICAL` produced on this lane (`guardrail_blocked`), the second
   * with the frozen `ContextJudgeUnavailableError` (`text_unavailable`, the guardrail-outage code) —
   * fail closed, never "in scope". The judge raises the OD-9 exclusion notices itself.
   */
  private async judgeLiveContext(
    session: LiveSession,
    input: { from: number; to: number; previousVisits?: string; sameDayPrequel: string },
  ): Promise<LiveContextJudgement> {
    const windowChunks = this.extendJudgeChunks(session, input.to).filter((chunk) => chunk.end > input.from && chunk.start < input.to);
    const items: ContextJudgeItem[] = [];
    const chunkIds = new Map<string, LiveJudgeChunk>();
    for (const chunk of windowChunks) {
      const text = session.transcriptParts
        .slice(chunk.start, chunk.end)
        .filter((part) => part.length > 0)
        .join(' ')
        .trim();
      if (!text) continue;
      const id = `transcript:${chunk.start}`;
      chunkIds.set(id, chunk);
      items.push({ id, kind: 'transcript', text });
    }
    for (const note of session.contextNotes) {
      if (!note.text.trim()) continue;
      items.push({
        id: note.contextItemId,
        kind: note.contextType === ContextItemType.ATTACHMENT ? 'attachment_text' : 'case_note',
        text: note.text,
      });
    }
    const previousVisits = input.previousVisits?.trim() ?? '';
    if (previousVisits) items.push({ id: LIVE_JUDGE_PREVIOUS_VISITS_ID, kind: 'prior_visit', text: previousVisits });
    const sameDayPrequel = input.sameDayPrequel.trim();
    if (sameDayPrequel) items.push({ id: LIVE_JUDGE_SAME_DAY_PREQUEL_ID, kind: 'prior_visit', text: sameDayPrequel });

    const none: LiveContextJudgement = {
      excludedParts: new Set(),
      excludedNoteIds: new Set(),
      previousVisitsInScope: true,
      sameDayPrequelInScope: true,
    };
    if (items.length === 0 || !this.contextJudge) return none;

    let result: Awaited<ReturnType<IContextMedicalJudgeService['judge']>>;
    try {
      result = await this.contextJudge.judge({ tenantId: session.tenantId, consultationId: session.consultationId, items });
    } catch (error) {
      // PHI-safe: the class and the item COUNT, never a text.
      this.logger.warn({
        message: 'Live context judge unavailable — the document is not generated this flush (fail closed)',
        consultationId: session.consultationId,
        itemCount: items.length,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return { ...none, block: new ContextJudgeUnavailableError('GUARDRAIL_UNAVAILABLE: context medical judge unavailable', { cause: error }) };
    }

    const inScope = new Set(result.inScopeIds);
    const excludedParts = new Set<number>();
    for (const [id, chunk] of chunkIds) {
      if (inScope.has(id)) continue;
      for (let i = Math.max(chunk.start, input.from); i < Math.min(chunk.end, input.to); i++) excludedParts.add(i);
    }
    const excludedNoteIds = new Set(
      session.contextNotes.filter((note) => note.text.trim() && !inScope.has(note.contextItemId)).map((note) => note.contextItemId),
    );
    if (result.excludedIds.length > 0 || result.refused) {
      this.logger.log({
        message: result.refused
          ? 'Live context refused by the medical judge — no in-scope context'
          : 'Live context items left out by the medical judge',
        consultationId: session.consultationId,
        itemCount: items.length,
        excludedCount: result.excludedIds.length,
      });
    }
    return {
      excludedParts,
      excludedNoteIds,
      previousVisitsInScope: !previousVisits || inScope.has(LIVE_JUDGE_PREVIOUS_VISITS_ID),
      sameDayPrequelInScope: !sameDayPrequel || inScope.has(LIVE_JUDGE_SAME_DAY_PREQUEL_ID),
      ...(result.refused ? { block: new Error(LIVE_DEGRADE_GUARDRAIL_BLOCKED) } : {}),
    };
  }

  private async resumePersistedNote(session: LiveSession, template: ResolvedDocumentTemplate): Promise<void> {
    if (session.lastPayload) return;
    const resumed = await this.sections().readDocument(
      session.tenantId,
      session.consultationId,
      template.slug,
      template.compiled.checklist.map(({ key, title }) => ({ key, title })),
      // Only THIS encounter's rows: an earlier encounter's note is not the note this one continues.
      await this.sessionEncounterSeq(session),
    );
    // A consultation with no rows, or with rows that are all empty, is an ordinary first recording.
    if (!resumed || !resumed.some((section) => section.content.trim().length > 0)) return;
    // Re-checked after the await: a flush that published while this read was in flight owns the
    // note, and overwriting its payload with the older persisted rows would undo it.
    if (session.lastPayload) return;

    const runningSummary = buildRunningSummary(resumed);
    session.lastPayload = { ...this.emptyPayload(session.consultationId), sections: resumed, runningSummary };
    this.logger.log({
      message: 'Resumed the persisted case note for a new live session',
      consultationId: session.consultationId,
      sectionCount: resumed.length,
      // PHI-safe: a size, never the note.
      summaryChars: runningSummary.length,
    });
  }

  private async runFlush(consultationId: string, opts?: { force?: boolean }): Promise<LiveSummaryEventDto | null> {
    const session = this.sessions.get(consultationId);
    if (!session) return null;
    this.clearTimer(session);

    // `let`: TASK-1050 W2g's composer exclusion (below) may leave items out after this first read.
    let transcript = session.transcriptParts.join(' ').trim();
    let notes = session.contextNotes
      .map((n) => n.text)
      .join('\n')
      .trim();
    if (!transcript && !notes) return null;

    // Min-interval throttle (P0-A): coalesce a burst into a single trailing re-run so
    // a busy session never exceeds one TEXT call per `agentic.context.liveFlush.minIntervalMs`.
    //
    // Read off `lastAgenticContext` — the snapshot the synchronous ingest/debounce paths already
    // use for `idleMs` — because this gate runs BEFORE this flush resolves its own knobs. So a
    // registry write governs from the flush after the one that observes it, which is the same
    // one-flush lag `scheduleFlush` has always had and is what keeps this path synchronous.
    const elapsed = Date.now() - session.lastFlushAt;
    if (!opts?.force && elapsed < this.lastAgenticContext.minIntervalMs) {
      this.scheduleThrottledFlush(session);
      return session.lastPayload ?? null;
    }

    // TASK-1000 — `lastFlushAt` is stamped when this flush ENDS (see the `finally` at the bottom
    // of this method), not here.
    //
    // It used to be stamped here, at the START, which made `minIntervalMs` a start-to-start
    // floor: a 4 s window against a 6-35 s generation had always reopened by the time the
    // generation returned, so the next flush ran immediately. Measured on dev 2026-09-22 the
    // minimum idle between generations was 0.1 s and the live model was busy for 45-82% of every
    // recording session. A floor smaller than the work it gates cannot throttle that work, and
    // the descriptor promises it can ("raising it makes the note update less often and costs
    // less"). Stamping on completion makes the knob mean what it says at any generation speed.
    //
    // The in-flight flush is still protected from a concurrent one by the single-flight gate
    // above, not by this stamp — so moving it cannot admit a second parallel generation.
    session.pendingSegments = 0;

    //  — a memo scoped to THIS flush. Not to the session: a guard
    // verdict is a statement about a specific text at a specific moment, so
    // carrying it across flushes would serve a verdict computed against an older
    // note.
    const guards = new GuardMemo();

    // The session's FROZEN agent. Resolved once at `start`;
    // from the second flush on this is a settled promise, i.e. a microtask and
    // ZERO blocking I/O. The very first flush of a session may await the
    // in-flight start-time resolution (bounded, ≤4 reads, once per session).
    // `ensureAgentResolved` never rejects, so this can never fail a flush.
    const agent = session.agentSnapshot ?? (session.agentSnapshot = await (session.agentPromise ?? this.ensureAgentResolved(session)));

    // the session's FROZEN document template, resolved and cached
    // with exactly the same discipline as the agent above. `ensureTemplateResolved`
    // never rejects (the service's own `resolveForGeneration` fails open to the
    // platform shape), so this can never fail a flush.
    const template = session.templateSnapshot ?? (session.templateSnapshot = await (session.templatePromise ?? this.ensureTemplateResolved(session)));

    // task 13 — the SUBSTRATE GATE. Awaited here rather than checked at
    // `start()` because `start` is synchronous for the recording controller;
    // resolving it is a row read. `false` means this engine publishes NOTHING for this
    // consultation — the fix for "the hardcoded loop runs regardless of what the tenant
    // authored".
    //
    // `false` now means "governed AND in legacy mode". A governed session in
    // GRAPH mode resolves `true` and walks the governing definition's realtime lane below;
    // `session.governedByTenantWorkflow` is what keeps it off the legacy branch.
    const substrateAllowed =
      session.substrateAllowed ?? (session.substrateAllowed = await (session.substratePromise ?? this.ensureSubstrateResolved(session)));
    if (!substrateAllowed) return null;

    // the session's FROZEN realtime lane. `null` routes this flush
    // down the LEGACY path (the per-tenant flag is off, or its resolution failed).
    const lane =
      session.laneSnapshot !== undefined
        ? session.laneSnapshot
        : (session.laneSnapshot = await (session.lanePromise ?? this.ensureLaneResolved(session)));

    // Resolve the effective agentic.context.* knobs for THIS flush.
    // Refreshing here (rather than at construction) is what makes the control plane
    // real: a super admin's registry write governs the very next flush, with no
    // redeploy. It also refreshes the snapshot the synchronous ingest/debounce
    // paths read.
    const agenticContext = await this.resolveAgenticContext(session.tenantId);
    // TASK-891 B1 — the realtime TEXT budget, resolved for THIS flush by the same
    // control-plane contract: a super admin's write governs the next flush, no redeploy.
    await this.resolveTextTimeoutMs(session.tenantId);
    await this.resolveGroundednessEnabled(session.tenantId);
    // TASK-940 — the seven former constructor freezes, on the same contract.
    await this.resolveRealtimeBudgets(session.tenantId);

    // TASK-939 R9 — resume the note a previous session already wrote.
    //
    // Awaited by EVERY flush through a memoised promise, exactly like the agent, template,
    // substrate and lane resolutions above — and for a reason that is not merely stylistic. A
    // once-only `await` on the first flush is ASYMMETRIC: the first generation ends up one microtask
    // behind every later one, so a forced flush (`stop()`'s) reaches the model FIRST while the
    // opening flush is still resolving. That is an observable reordering of which generation issues
    // which model call, and a background read has no business causing it. Awaiting the same settled
    // promise on every flush costs one microtask for all of them and changes no ordering at all.
    await (session.resumePromise ??= this.resumePersistedNote(session, template));

    // TASK-1050 W2g (README §9.8.1) — a guardrail HOLD pauses this lane. The hold is the gateway
    // ingest's to enter and the clinician's to resolve; this lane keeps no state of its own about it
    // and reads the consultation's `processingReason` on every tick instead. While held: no TEXT call,
    // the last good note stands, and the transcript keeps accumulating for the flush after the resume.
    if (await this.isGuardrailHeld(session)) {
      this.logger.log({ message: 'Live summary paused — the consultation is in a guardrail hold', consultationId });
      return session.lastPayload ?? null;
    }
    // TASK-1050 W2g (README §9.7.5/§9.7.6) — what the record says must not reach a model again is left
    // out of this and every later prompt: a WITHHELD item always, a BLOCKED one once resolved
    // `item_excluded`. Without it a resume after an inbound block would re-send the blocked text and
    // re-block on the very next flush.
    if (this.applyLiveExclusion(session, await this.resolveLiveExclusion(session))) {
      transcript = session.transcriptParts.join(' ').trim();
      notes = session.contextNotes
        .map((n) => n.text)
        .join('\n')
        .trim();
      if (!transcript && !notes) return session.lastPayload ?? null;
    }

    // TASK-1063 1a — a flush that entered before `stop()` and was still resolving its knobs must not
    // claim a generation now: the stop runs no generation and supersedes the one in flight, so a claim
    // here would put a fresh TEXT call on the live lane after the clinician stopped.
    if (session.stopping && !opts?.force) return session.lastPayload ?? null;

    // Supersede any in-flight generation: abort its HTTP calls and claim a new id.
    const myGeneration = ++session.generation;
    session.generationClaimedAt = Date.now();
    session.abortController?.abort();
    const abortController = new AbortController();
    session.abortController = abortController;
    const signal = abortController.signal;
    const isStale = (): boolean => this.sessions.get(consultationId) !== session || session.generation !== myGeneration;
    // TASK-1076 — start this flush's NER-row hygiene read now, so it has settled by the time the
    // early entity snapshot needs it (that path must not add a round trip before it publishes).
    void this.entityHygieneFor(session);

    // Incremental prompt (P0-B): refine the prior note with only the new
    // transcript delta since the last successful flush, keeping prompt size bounded.
    //
    // C5-04 — carry-forward truncation: when the un-flushed backlog exceeds
    // MAX_DELTA_CHARS, take whole segments from the HEAD (oldest-first, the early
    // clinical content) up to the cap and remember how far we got (`deltaEnd`).
    // The cursor advances only over what was actually sent, so the overflow tail
    // is carried into the NEXT flush instead of being dropped and skipped past —
    // the old `slice(-MAX)` kept the tail and then jumped the cursor to the full
    // length, permanently losing the head. `deltaEnd === flushUpTo` in the common
    // (unbounded) case, so bounded deltas behave exactly as before.
    const flushUpTo = session.transcriptParts.length;
    const windowed = agenticContext.transcriptMode === 'windowed';
    const deltaSegments: string[] = [];
    // The INDEX the delta starts at, tracked beside the text so the per-utterance metadata for
    // exactly this delta can be rebuilt from `transcriptSegments` below. Both branches take a
    // CONTIGUOUS range — `whole` from the cursor forward, `windowed` from the tail back — so a
    // start and an end describe it completely.
    let deltaStart = session.flushedTranscriptCount;
    let deltaEnd = session.flushedTranscriptCount;
    let deltaLen = 0;
    let deltaTruncated = false;
    let elidedParts = 0;
    // TASK-1000 OD-5 — the cap this flush actually applies, shrunk while the session is
    // recovering from a generation that could not fit its answer in the output budget.
    //
    // In the ordinary case (`deltaShrinkFactor === 1`) the configured cap is used VERBATIM. The
    // `LIVE_DELTA_MIN_CHARS` floor bounds the DIVISION only, and is itself capped by the
    // configured value: a deployment (or a test) that deliberately sets a small cap must get the
    // cap it asked for, not this floor. Getting that wrong would silently widen every configured
    // window to 1500 characters.
    const effectiveDeltaMaxChars =
      session.deltaShrinkFactor === 1
        ? agenticContext.liveDeltaMaxChars
        : Math.max(
            Math.min(agenticContext.liveDeltaMaxChars, LIVE_DELTA_MIN_CHARS),
            Math.floor(agenticContext.liveDeltaMaxChars / session.deltaShrinkFactor),
          );

    if (windowed) {
      // Windowed mode: take the most RECENT segments that fit.
      //
      // The prior note already carries everything older, so on overflow the
      // oldest backlog largely re-describes what the note has while the NEWEST
      // content is precisely what it lacks. Walk backwards from the tail, then
      // restore chronological order for the prompt.
      //
      // The cursor advances over the WHOLE backlog (`deltaEnd = flushUpTo`):
      // unlike `whole` mode there is no carry-forward, because a skipped head
      // would only get older and lose again on the next flush. That is a real
      // trade — elided transcript is not re-sent — so the prompt says so
      // explicitly rather than presenting a partial window as the full encounter.
      for (let i = flushUpTo - 1; i >= session.flushedTranscriptCount; i--) {
        const part = session.transcriptParts[i];
        const separator = deltaSegments.length > 0 ? 1 : 0;
        if (deltaSegments.length > 0 && deltaLen + separator + part.length > effectiveDeltaMaxChars) {
          deltaTruncated = true;
          break;
        }
        deltaSegments.unshift(part);
        deltaLen += separator + part.length;
      }
      elidedParts = flushUpTo - session.flushedTranscriptCount - deltaSegments.length;
      deltaStart = flushUpTo - deltaSegments.length;
      deltaEnd = flushUpTo;
    } else {
      for (let i = session.flushedTranscriptCount; i < flushUpTo; i++) {
        const part = session.transcriptParts[i];
        const separator = deltaSegments.length > 0 ? 1 : 0; // the joining space
        // The `deltaSegments.length > 0` guard always admits the FIRST segment so the
        // cursor can always advance (no stall). Consequently the cap is a
        // SOFT per-flush bound — a single segment larger than the cap is still sent whole.
        if (deltaSegments.length > 0 && deltaLen + separator + part.length > effectiveDeltaMaxChars) {
          deltaTruncated = true;
          break; // stop at the head boundary — the rest carries forward
        }
        deltaSegments.push(part);
        deltaLen += separator + part.length;
        deltaEnd = i + 1;
      }
    }

    const delta = deltaSegments.join(' ').trim();
    if (deltaTruncated) {
      session.truncatedDeltaCount += 1;
      // PHI-safe: sizes/counts only — never transcript text.
      this.logger.warn({
        message: windowed
          ? 'Live summary transcript windowed — older backlog elided (B3)'
          : 'Live summary transcript delta truncated — carrying overflow forward (C5-04)',
        consultationId,
        truncatedDeltaCount: session.truncatedDeltaCount,
        deltaChars: delta.length,
        carriedForwardParts: flushUpTo - deltaEnd,
        elidedParts,
      });
    }
    // TASK-1050 W2g — the context items behind this flush's data regions (the transcript window's
    // segments, the clinician's notes, the previous note's snapshot item), for `region_items`. The
    // window is the delta when there is one, else the whole transcript (`delta || transcript` below).
    // Started, not awaited: nothing between the generation claim and the TEXT call may wait on it.
    const guardrailTurn: LiveGuardrailTurn = {
      regionItems: this.resolveRegionItems(session, delta ? deltaStart : 0, delta ? deltaEnd : flushUpTo),
      notices: [],
      outputNotices: [],
      stop: null,
    };
    session.guardrailTurn = guardrailTurn;
    const priorSections = session.lastPayload?.sections ?? [];
    // TASK-939 §2.2 — the prior note, WITH ITS STRUCTURE.
    //
    // This used to be `session.lastPayload?.runningSummary`, which is
    // `buildRunningSummary(sections)`: an unlabelled `\n\n` join of the section BODIES, titles and
    // keys discarded. The model was then asked to emit a KEYED document against the compiled
    // template schema, so every turn it had to re-derive which prose belonged to which section —
    // and re-emit all of it. Telling it "merge, don't restart" against a prompt that structurally
    // required a full re-partition is the contradiction that produced the reported defect.
    //
    // `buildRunningSummary` keeps its real job (the offset base NER entities index); it was simply
    // never the right thing to feed back as the prior note. The sections, titles intact, were two
    // lines away the whole time.
    const priorNote = this.renderPriorNote(priorSections, template.compiled);
    // The stable lead-in now comes from the FROZEN snapshot rather than the
    // module constant. Prefix-cache friendliness is preserved BY CONSTRUCTION:
    // the prefix is frozen per session, so it stays byte-identical across every
    // flush — exactly the property the constant used to provide.
    // What the client sent at `open`, resolved once for the session (the read is memoised, so
    // asking for it here costs nothing the run context below was not going to pay anyway).
    const clientContext = await this.resolveClientContext(session);
    // TASK-1020 — the same-day prequel and lab results, resolved once at start (memoised, never rejects).
    const carry = await (session.carryContextPromise ?? NO_CARRY_CONTEXT);
    const carryBlocks = { sameDayPrequel: carry.sameDayPrequel.summary, testResults: carry.testResults, vitalsStatedToday: '' };
    // TASK-1059 C-0 (OD-5) — judge the narrative CONTEXT before it is combined with the prompt, and
    // compose only what is in scope (OD-9). Typed fields (vitals, lab results) are never sent (OD-8);
    // the lane's own previous note is not context. Only when a judge is wired: without one this block
    // adds no await at all, so the claim-to-TEXT path is unchanged.
    const sourceFrom = delta ? deltaStart : 0;
    const sourceTo = delta ? deltaEnd : flushUpTo;
    let sourceTranscript = delta || transcript;
    let previousVisitsForPrompt = clientContext.previousVisits;
    let excludedParts: ReadonlySet<number> | undefined;
    if (this.contextJudge) {
      const judged = await this.judgeLiveContext(session, {
        from: sourceFrom,
        to: sourceTo,
        previousVisits: clientContext.previousVisits,
        sameDayPrequel: carryBlocks.sameDayPrequel,
      });
      if (isStale()) return this.dropStale(session);
      if (judged.block) guardrailTurn.contextBlock = judged.block;
      if (judged.excludedNoteIds.size > 0) {
        notes = session.contextNotes
          .filter((note) => !judged.excludedNoteIds.has(note.contextItemId))
          .map((n) => n.text)
          .join('\n')
          .trim();
      }
      if (!judged.previousVisitsInScope) previousVisitsForPrompt = undefined;
      if (!judged.sameDayPrequelInScope) carryBlocks.sameDayPrequel = '';
      if (judged.excludedParts.size > 0) {
        excludedParts = judged.excludedParts;
        // NOT trimmed: `buildGraphSegments` measures its offsets against exactly this join.
        const kept = session.transcriptParts.slice(sourceFrom, sourceTo).filter((_, k) => !judged.excludedParts.has(sourceFrom + k));
        sourceTranscript = kept.join(' ').trim() ? kept.join(' ') : '';
      }
    }
    // TASK-1022 (D-GROUND) — what this turn may be grounded in, for `applyTurn`'s guard: the WHOLE
    // transcript so far (not the delta) plus the clinician's context notes, against the same two
    // reference blocks the prompt appends. Built from the same values the prompt is, so the guard
    // judges exactly what the model was shown.
    // TASK-1092 wave-6 lane B (N8/F9) — who spoke each utterance, from the client's metadata timeline.
    const speakersResolving = this.resolveDeclaredSpeakers(session);
    if (speakersResolving) {
      await speakersResolving;
      if (isStale()) return this.dropStale(session);
    }
    const turnGrounding: TurnGrounding = {
      transcript: notes ? `${transcript}\n${notes}` : transcript,
      sameDayPrequel: carryBlocks.sameDayPrequel,
      testResults: carryBlocks.testResults,
      // TASK-1074 items 2 + 5 — the clinic's dated vitals and notes are reference in today's sections too.
      ...(clientContext.vitals ? { clinicVitals: clientContext.vitals } : {}),
      ...(previousVisitsForPrompt ? { previousVisits: previousVisitsForPrompt } : {}),
      // TASK-1079 r17 lane L (f) — who spoke each utterance, so a clinician's question is not narrated as the patient's.
      ...this.speakerUtterances(session),
    };
    // TASK-1074 item 2 — what this consultation states today, compiled by code (the WHOLE transcript so far).
    carryBlocks.vitalsStatedToday =
      liveVitalsStatedToday({ transcript, sameDayPrequel: carryBlocks.sameDayPrequel, clinicVitals: clientContext.vitals }) ?? '';
    // TASK-1001 (owner decision 2026-09-23) — the platform-default OUTPUT language, frozen on the
    // session. Resolved here, before either prompt is built, so both branches state the same one.
    const platformOutputLanguageTag = await this.sessionPlatformOutputLanguage(session);
    const promptParts = this.buildLivePromptParts(
      priorNote,
      sourceTranscript,
      notes,
      elidedParts > 0,
      this.stablePrefixFor(agent, template),
      template.compiled.title,
      // The LEGACY branch serves the session's frozen snapshot, whose system prompt is a single
      // template body with no fragment list — so no tenant policy can be selected here and the
      // platform default is always stated.
      this.operatingFrame(template, resolveOutputLanguage(false, platformOutputLanguageTag)),
      // TASK-939 OD-2(a) — the turn contract's prose half, kept beside its schema so the two
      // cannot drift.
      turnInstruction(template.compiled),
      clientContext.vitals,
      previousVisitsForPrompt,
      carryBlocks,
      agenticContext.realtimePromptMaxTokens,
    );
    // TASK-943 — the run's expression/prompt context, built ONCE per flush. The lane evaluates its
    // guards against it and every `core.agent` renders its instruction from its `trigger` root, so
    // computing it twice would risk the two disagreeing within one turn.
    const runContext = await this.realtimeRunContext(session);
    // The compiled view the TEXT call decodes against THIS turn. A derived object, not a mutation:
    // `template.compiled.responseFormat` is persisted on `DocumentTemplateVersion` and is the
    // durable finalisation path's contract too.
    const turnCompiled: CompiledDocumentTemplate = { ...template.compiled, responseFormat: buildTurnResponseFormat(template.compiled) };

    // TEXT first (a structured S/O/A/P running note), then NER over the resulting
    // `runningSummary` (the canonical text the entity highlight offsets index — so it
    // must be produced before NER runs). Both calls retain the last-good value if the
    // service is down.
    let sections = priorSections;
    // The last-good note, for the degrade paths below. NOT `priorNote`, which is now the STRUCTURED
    // prompt rendering — publishing that as `runningSummary` would put section headings into the
    // text NER offsets index against.
    let runningSummary = session.lastPayload?.runningSummary ?? '';
    // TASK-939 — the per-section writes this flush implies, and what it refused. Empty on a flush
    // that produced nothing; `publishSectionPatches` consumes it instead of re-walking every
    // section, so a quiet section costs no write and publishes no patch.
    let turnWrites: TurnSectionWrite[] = [];
    let turnRefusals: TurnRefusal[] = [];
    // TASK-1001 (Phase 5) — already-recorded sentences this turn's additions carried, dropped
    // by the append guard. A count: what repeats is clinical text and never leaves this scope.
    let turnDroppedSentences = 0;
    // TASK-1001 (wave 2) — runs this turn wrote that another section already carried: flagged, not
    // dropped, and counted here so `repetition_pressure` sees them.
    let turnCrossSectionDuplicates = 0;
    // TASK-1022 (D-GROUND) — reference-only sentences the grounding guard dropped this turn.
    let turnUngroundedSentences = 0;
    // TASK-1092 NL — section writes carrying Indic script this turn (detection only).
    let turnScriptWrites = 0;
    /** True when the turn contract could not be honoured and this flush fell back to a full rewrite. */
    let turnDegraded = false;
    /**
     * TASK-939 R11 — where the transcript cursor WOULD advance to, applied only once this flush has
     * survived every staleness check.
     *
     * The cursor used to be written the moment TEXT returned, while two `await`s (the NLP call, and
     * the graph lane's degrade publish) still stood between that point and the final `isStale()`.
     * A `stop()`-forced flush superseding inside either window returned through `dropStale` without
     * ever reaching `session.lastPayload = payload` — so the generation's content was discarded
     * while the cursor stayed advanced past the transcript that produced it, and that stretch of
     * the encounter never reached any note again.
     */
    let cursorAdvanceTo: number | null = null;
    let textFailed = false;
    /**
     * TASK-946 D6 — the LEGACY path's reason code, when its one TEXT call threw.
     *
     * The graph path takes its reason off the lane's degrade events; the legacy path has no
     * events, so the classification happens where the error is actually in hand. `undefined`
     * everywhere else, which is what makes "a reason exists" mean "something went wrong".
     */
    let legacyDegradeReason: string | undefined;
    let textLatencyMs = 0;
    // AD-1 generation stats for this flush (null unless TEXT
    // returned a stats block); surfaced on the payload as `metadata.stats`.
    let textStats: LiveSummaryStatsDto | null = null;
    // bounded JSON auto-repair telemetry. When the first
    // structured response is not valid SOAP JSON we do EXACTLY ONE corrective
    // retry; the repair TEXT call is recorded as its own ordered LLM_CALL step.
    let textRepaired = false;
    let repairLatencyMs = 0;
    let repairStats: LiveSummaryStatsDto | null = null;
    // ── — GRAPH MODE ────────────────────────────────────────────────
    // The session's frozen LANE decides what runs. A null lane is the LEGACY
    // path below, which stays executable until trajectory parity is proven on the
    // same transcript — this ticket does not remove it.
    //
    // The two branches produce the SAME locals, which is deliberate: everything
    // downstream (grounding, groundedness, publish, persist, stats, trajectory) is
    // shared, so the only thing that varies is HOW the note and the entities were
    // produced. That is also what makes the parity diff meaningful.
    // The capture node's output for THIS flush — the same `delta || transcript`
    // the legacy path feeds NER, which is what makes the platform lane's
    // behaviour identical rather than merely similar.
    // TASK-1059 C-0 — minus the transcript chunks the context judge left out (`sourceTranscript`).
    session.pendingGraphTranscript = sourceTranscript;
    // The metadata for exactly the string above, and over the same index range — `delta` is a
    // WINDOW on most turns, so segments built against the whole session transcript would carry
    // offsets pointing past the end of what the node actually published.
    session.pendingGraphSegments = this.buildGraphSegments(session, sourceFrom, sourceTo, excludedParts);
    session.pendingGraphAudio = {
      kind: 'stream',
      ...(session.sessionId === undefined ? {} : { sessionId: session.sessionId }),
      ...(session.sttStreamEpochMs === undefined ? {} : { epochMs: session.sttStreamEpochMs }),
    };
    const graph = lane
      ? await this.runGraphLane(session, lane, {
          buildPrompt: (sourceText, policySelected) =>
            this.buildLivePromptParts(
              priorNote,
              sourceText,
              notes,
              elidedParts > 0,
              this.stablePrefixFor(agent, template),
              template.compiled.title,
              this.operatingFrame(template, resolveOutputLanguage(policySelected, platformOutputLanguageTag)),
              turnInstruction(template.compiled),
              clientContext.vitals,
              previousVisitsForPrompt,
              carryBlocks,
              agenticContext.realtimePromptMaxTokens,
            ),
          agent,
          template,
          signal,
          isStale,
          priorSections,
          runContext,
          grounding: turnGrounding,
        })
      : null;
    if (graph === 'stale') return this.dropStale(session);

    // a GOVERNED consultation NEVER falls through to the legacy engine.
    //
    // `runGraphLane` returns null when the tenant's lane could not be WIRED (a
    // `RealtimeBindingError`), and for an ungoverned session that legitimately means "publish
    // something rather than nothing". For a governed one it would mean a hardcoded document
    // written beside the one the durable run owns — the exact hazard the substrate gate exists
    // to prevent, arriving through the one door the gate no longer closes. So: publish nothing,
    // persist nothing, advance no cursor. The next flush walks the lane again, and the binding
    // error is already logged at ERROR by `runGraphLane`.
    if (!graph && session.governedByTenantWorkflow) {
      this.logger.warn({
        message: 'Governing workflow’s realtime lane could not be walked — publishing nothing rather than falling back to the legacy engine',
        consultationId,
        definitionSlug: lane?.definitionSlug ?? null,
      });
      return null;
    }

    if (graph) {
      if (graph.sections.length > 0) {
        sections = graph.sections;
        runningSummary = graph.runningSummary;
        turnWrites = graph.turnWrites;
        turnRefusals = graph.turnRefusals;
        turnDroppedSentences = graph.turnDroppedSentences;
        turnCrossSectionDuplicates = graph.turnCrossSectionDuplicates;
        turnUngroundedSentences = graph.turnUngroundedSentences;
        turnScriptWrites = graph.turnScriptWrites;
        turnDegraded = graph.turnDegraded;
        cursorAdvanceTo = deltaEnd;
      }
      textFailed = graph.textFailed;
      textLatencyMs = graph.textLatencyMs;
      textStats = graph.textStats;
      textRepaired = graph.textRepaired;
      repairLatencyMs = graph.repairLatencyMs;
      repairStats = graph.repairStats;
    }

    if (!graph) {
      // The TEXT wait, for a call that FAILS: `firstCall.latencyMs` only exists on success, and a
      // failed flush reporting `textLatencyMs: 0` hid exactly the slow calls worth seeing.
      const textStartedAt = Date.now();
      try {
        // Bounded JSON auto-repair. The strict parser is now the TURN parser
        // (TASK-939 OD-2(a)); the tolerant path reproduces the PRE-ticket whole-document
        // behaviour, for a provider that ignores `response_format` and answers with the document
        // rather than with its contribution. A retry only runs when `response_format` was actually
        // sent (structured) — an engine that ignores it returns prose by design, so
        // a retry could never yield JSON and is skipped. The corrective instruction
        // is appended (not prepended) to keep the prefix-cache-stable lead-in intact.
        const outcome = await generateJsonWithRepair<AppliedTurn, LiveSoapCall>({
          generate: async (retry) => {
            const startedAt = Date.now();
            const { text, stats, structured } = await this.callText(
              promptParts,
              session.tenantId,
              signal,
              retry?.corrective,
              agent,
              // The turn schema, swapped in by DERIVING a compiled view rather than by threading a
              // new parameter: `responseFormat` is the only field the call path reads, and
              // `CompiledDocumentTemplate.responseFormat` is a persisted artifact the durable
              // finalisation path also decodes against, so it must not be changed in place.
              turnCompiled,
              undefined,
              session.consultationId,
              runContext.trigger as Readonly<Record<string, unknown>>,
              retry !== undefined,
            );
            return { text, stats, structured, latencyMs: Date.now() - startedAt };
          },
          parseStrict: (text) => {
            const turn = parseTurnJson(text, template.compiled);
            return turn ? applyTurn(priorSections, turn, template.compiled, turnGrounding) : null;
          },
          parseTolerant: (call) => {
            // DEGRADE. Try the whole-document JSON first, then prose — both are "the model answered
            // with the document", which is the old behaviour, so both become replaces and the flush
            // records that it took this path. The churn metric is what makes a tenant stuck here
            // visible instead of silently fine.
            const asJson = parseDocumentJson(call.text, template.compiled);
            const parsed = asJson && asJson.length > 0 ? asJson : parseDocumentSections(call.text, template.compiled);
            turnDegraded = true;
            return wholeDocumentAsTurn(parsed, template.compiled, turnGrounding);
          },
          // TASK-1000 — a cut-off STRUCTURED generation never reaches `parseTolerant`; it raises,
          // and the catch below turns it into a failed flush that keeps the prior note. The
          // retry's raised budget is applied inside `callText`, the only place that can resolve
          // the base budget it doubles.
          //
          // `call.structured` is part of the condition deliberately. A provider that ignores
          // `response_format` (Ollama, by design) answers in prose, and a truncated PROSE note is
          // still readable text the section parser can partition — degraded, but not the failure
          // this ticket is about. The defect is a JSON DOCUMENT cut mid-token, which parses as
          // nothing and degrades into a fragment wearing a section's name.
          isTruncated: (call) => call.structured && call.stats?.stop_reason === 'length',
          // Retry only a genuine malformed-JSON attempt: structured output was
          // requested AND the text opens a JSON object. Clean prose (no leading
          // `{`) is served by the tolerant regex parser with no wasted regen.
          //
          // TASK-939 — and NOT when the text is a well-formed WHOLE-DOCUMENT response. Such an
          // output failed the turn parser but is perfectly usable through the degrade path, so
          // regenerating it buys nothing and costs a second model call on the clinician's live
          // path. Without this, switching to the turn contract silently doubled the calls for
          // every provider that answers with the document.
          shouldRepair: (first) => first.structured && looksLikeJsonObject(first.text) && parseDocumentJson(first.text, template.compiled) === null,
        });
        if (isStale()) return this.dropStale(session);

        const [firstCall, repairCall] = outcome.calls;
        textLatencyMs = firstCall.latencyMs;
        textStats = firstCall.stats;
        textRepaired = outcome.repaired;
        if (repairCall) {
          repairLatencyMs = repairCall.latencyMs;
          repairStats = repairCall.stats;
        }

        // TASK-1092 NL — the writes stand as the model wrote them, Malayalam-mixed text included (owner,
        // 2026-10-22: "Do NOT filter any words"); only their script is counted.
        const applied = outcome.value;
        turnScriptWrites = countScriptWrites(applied.writes);
        // A turn that changed NOTHING is a real outcome, not a failure: the new transcript may have
        // carried no clinical content. The cursor must still advance — the delta WAS consumed — but
        // nothing is written or published, which is the whole point of an additive contract.
        sections = applied.sections;
        runningSummary = buildRunningSummary(applied.sections);
        turnWrites = applied.writes;
        turnRefusals = applied.refusals;
        turnDroppedSentences = applied.droppedSentenceCount;
        turnCrossSectionDuplicates = applied.crossSectionDuplicateCount;
        turnUngroundedSentences = applied.ungroundedSentenceCount ?? 0;
        // Advance only over the segments actually sent (C5-04): on a truncated
        // flush `deltaEnd < flushUpTo`, so the carried-forward tail is re-sent next.
        //
        // TASK-939 R11 — RECORDED, not written. The write happens after the LAST staleness check
        // (see `cursorAdvanceTo`'s declaration); writing it here left the cursor advanced past a
        // delta whose content a later `dropStale` then discarded.
        cursorAdvanceTo = deltaEnd;
      } catch (error) {
        if (isStale()) return this.dropStale(session);
        textFailed = true;
        if (textLatencyMs === 0) textLatencyMs = Date.now() - textStartedAt;
        // TASK-1000 OD-5 — an output truncation shrinks the NEXT delta. The cursor has correctly
        // not advanced, so without this the retry re-sends the same material plus more.
        if (error instanceof TruncatedGenerationError) this.shrinkDelta(session);
        // TASK-946 D6 — classified HERE, where the error is in hand; the message stays in the
        // server log and only the code reaches the clinician's feed.
        legacyDegradeReason = degradeCode(error, LIVE_DEGRADE_FALLBACK);
        this.logger.warn({
          message: 'TEXT running-summary call failed',
          consultationId,
          degradeReason: legacyDegradeReason,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Extract-from-source + entity-ground (SPEER). Run NER over the RAW
    // TRANSCRIPT DELTA (the same `delta || transcript` that feeds TEXT), NOT the generated note:
    // the LLM running note carries a material hallucination base rate, so NER over the note
    // laundered invented findings/medications into first-class clinical entities. The
    // transcript-sourced entities are then GROUNDED back to the rendered note (below) — a
    // mention that survives only in the note with no transcript support is never a candidate
    // here (NER never sees the note) and is therefore never surfaced.
    //
    // WHICH tools run is now the session's frozen `toolPlan`
    // (OD-5(b): config-driven, NOT a model-initiated loop). `ner` and `vitals`
    // are two plan keys served by ONE executor and ONE HTTP call — disabling
    // `vitals` filters the block off that same response rather than saving a
    // request, and disabling BOTH is what skips the call entirely. The registry
    // context receives `nerSourceText` and nothing else, so the anti-laundering
    // rule above is enforced by the executor's input TYPE, not by convention.
    // in GRAPH MODE the entity extraction was performed by the lane's
    // `consultation.extractEntities` node, bound to its declared `in: transcript`
    // port. The anti-laundering rule is enforced there by the executor's port-type
    // check, which refuses `document -> transcript` outright.
    const nerSourceText = sourceTranscript;
    const priorEntities = session.lastPayload?.entities ?? [];
    let extracted: LiveSummaryEntityDto[] = [];
    let flushVitals: LiveSummaryVitalsDto | undefined;
    let nlpFailed = false;
    let nlpLatencyMs = 0;
    let nlpRan = false;
    // Lane N — the tenant instruction's IMPORTANT FINDINGS for this flush. Only graph mode can
    // produce them: they come from a node a tenant AUTHORED, and the legacy engine has no node to
    // author. A lane without one yields `[]`, which is why every pre-Lane-N session is untouched.
    let flushFindings: LiveSummaryEntityDto[] = [];
    if (graph) {
      extracted = graph.entities;
      flushFindings = graph.findings;
      flushVitals = graph.vitals;
      nlpFailed = graph.nlpFailed;
      nlpLatencyMs = graph.nlpLatencyMs;
      nlpRan = graph.nlpRan;
    }
    if (!graph) {
      const nerEnabled = this.toolRegistry.isEnabled(agent.toolPlan, 'ner');
      const vitalsEnabled = this.toolRegistry.isEnabled(agent.toolPlan, 'vitals');
      const nlpStartedAt = Date.now();
      try {
        if (nerSourceText && (nerEnabled || vitalsEnabled)) {
          nlpRan = true;
          const nlpResult = await this.toolRegistry.extraction().execute({ sourceText: nerSourceText, tenantId: session.tenantId }, signal);
          extracted = nerEnabled ? nlpResult.entities : [];
          flushVitals = vitalsEnabled ? nlpResult.vitals : undefined;
          nlpLatencyMs = Date.now() - nlpStartedAt;
        }
      } catch (error) {
        if (isStale()) return this.dropStale(session);
        nlpFailed = true;
        this.logger.warn({ message: 'NLP entity call failed', consultationId, error: error instanceof Error ? error.message : String(error) });
      }
    }

    // A2 — anchor THIS FLUSH's entities to the utterances that produced them, before anything
    // rebases them onto the note.
    //
    // Both branches above reach the same executor (`toolRegistry.extraction()` — the graph lane's
    // `consultation.extractEntities` node calls it through `capabilities.extractEntities`), so both
    // arrive here carrying raw `transcriptStart`/`transcriptEnd` into `nerSourceText`. And
    // `session.pendingGraphSegments` was built a few dozen lines above over EXACTLY that string,
    // in both modes — which is what makes one anchoring pass correct for both.
    //
    // Applied to the flush's OWN entities only. `priorEntities` were anchored by the flush that
    // extracted them, against a delta that no longer exists; re-anchoring them here would resolve
    // last turn's offsets against this turn's window and cite the wrong utterance.
    extracted = this.anchorEntitiesToTranscript(extracted, session.pendingGraphSegments);
    flushFindings = this.anchorEntitiesToTranscript(flushFindings, session.pendingGraphSegments);

    if (isStale()) return this.dropStale(session);

    // Live OUTPUT groundedness gate: verify the generated note
    // against the source transcript (∪ clinician notes, mirroring the durable sensor's
    // transcript ∪ evidence) BETWEEN building it and publishing it, so ungrounded
    // segments carry their mark before the clinician reads them. Degrade-safe →
    // fail-CLOSED: an unavailable gate yields `unverified` (never `grounded`) and the
    // feed still publishes — the live feed is never frozen or dropped by the gate.
    let groundedness: LiveSummaryGroundednessDto | undefined;
    let groundednessLatencyMs = 0;
    // C4: gated by the frozen plan — `enabled: null` (the default) defers to
    // `LIVE_DOC_GROUNDEDNESS_ENABLED`, exactly as before.
    if (this.toolRegistry.isEnabled(agent.toolPlan, 'groundedness') && runningSummary) {
      const groundednessStartedAt = Date.now();
      const guardSource = notes ? `${transcript}\n${notes}` : transcript;
      //  — through the per-FLUSH guard memo. With one document
      // this changes nothing (one call, one miss); with several documents drawn
      // from one transcript the same guard is asked the same question repeatedly,
      // and this is what stops that becoming N groundedness round-trips per turn.
      // The key carries the guard's CONFIG, so two thresholds stay two verdicts.
      const guardConfig = { timeoutMs: this.realtimeBudgets.groundednessTimeoutMs, maxRetries: this.realtimeBudgets.groundednessMaxRetries };
      groundedness = await guards.resolve(GUARDRAIL_GROUNDEDNESS_TOOL, guardConfig, `${runningSummary}\u0000${guardSource}`, () =>
        this.toolRegistry.guardrail().execute({ summary: runningSummary, sourceText: guardSource, tenantId: session.tenantId }, signal),
      );
      groundednessLatencyMs = Date.now() - groundednessStartedAt;
      if (isStale()) return this.dropStale(session);
    }

    // Ground the union of prior + newly-extracted transcript entities against the CURRENT note
    // . Merging with the prior set preserves the running highlight set across flushes
    // (NER only sees the new delta, but the note is cumulative — recall), and always re-grounding
    // against the current `runningSummary` keeps offsets valid even on the NLP-failure fallback.
    //
    // TASK-1059 RC-5 — but only once there IS a note. With no note yet (or when this flush failed and
    // the note on screen is not the one this turn's transcript was meant for) the grounding below
    // would answer `[]` and the clinician would see no highlight at all, although NER found them.
    const entityHygiene = await this.entityHygieneFor(session);
    const publishable = this.publishableEntities(
      [...priorEntities, ...extracted],
      runningSummary,
      textFailed || graph?.run.failed === true,
      entityHygiene,
    );
    // Lane N — findings go through the SAME grounding function, deliberately. A finding whose
    // surface form does not survive in the rendered note is DROPPED for the identical reason an
    // entity is: there is nothing to anchor a highlight to, and — because the findings pass reads
    // the transcript and never the note — a note-only (hallucinated) mention was never a
    // candidate. Merging with the prior set preserves the running highlight across flushes, since
    // each pass only sees the new delta while the note is cumulative.
    const priorFindings = session.lastPayload?.findings ?? [];
    const groundedFindings = this.groundEntitiesToNote([...priorFindings, ...flushFindings], runningSummary, entityHygiene);
    // TASK-1079 item 5 — and one mention is one chip across the two lists (penicillin as medication AND
    // allergy, "BP 150/95" in both), as the served Key Findings read the union.
    const { entities, findings } = reconcileLiveEntitySets(publishable, groundedFindings, runningSummary, entityHygiene);
    // Vitals accumulate across flushes (NER only sees the new delta) — a later
    // non-null value wins, prior values persist. Absent until one is seen.
    const vitals = this.mergeVitals(session.lastPayload?.vitals, flushVitals);

    // A3 — provenance names the agent that RAN THIS TURN, not the one frozen at recording start.
    //
    // The two are the same on a lane with one document node, and different on exactly the lane the
    // clinic runs: a `core.condition` visit-type split has a new-visit node and a revisit node, and
    // the session freeze resolves before the branch is taken. So a revisit consultation published
    // `metadata.agent.{id, promptTemplateId}` for the NEW-VISIT agent beside a
    // `metadata.stats.agent_slug` reading `…-summary-revisit`, in the same envelope — and anyone
    // auditing which prompt wrote a note had two answers and no way to choose.
    //
    // `graph.turnAgent` is derived from the candidate the call actually served (see
    // `turnAgentIdentity`), so the two fields now name one agent by construction. The frozen
    // snapshot remains the answer for a node with no `core.agent` binding and for the legacy path,
    // where it genuinely is what ran.
    const agentMetadata: LiveSummaryAgentDto | null =
      graph?.turnAgent ??
      (agent.promptTemplateId
        ? {
            id: agent.agentId,
            name: agent.agentName,
            promptTemplateId: agent.promptTemplateId,
            promptVersionNumber: agent.promptVersionNumber,
            resolvedFrom: agent.resolvedFrom,
          }
        : null);

    /**
     * TASK-946 D6 — the flush's own verdict, which nothing computed before.
     *
     * `turnDegraded` is a QUALITY signal about a flush that SUCCEEDED (the turn contract fell back
     * to a whole-document rewrite) and `textFailed` names one stage, so a reader of the stats had
     * no field that said "this flush produced no note". Two conditions make one:
     *   - the document generation did not succeed (`textFailed`), or
     *   - an `onError: 'fail'` node stopped the lane (`run.failed`), which no stats field carried.
     */
    const laneDegradeReason = graph ? realtimeDegradeReason(graph.run, lane) : legacyDegradeReason;
    const flushFailed = textFailed || graph?.run.failed === true;
    // TASK-1050 W2g — a guardrail STOP names itself, whichever engine met it: the graph executor turns
    // the 422 into a degraded node whose reason is the transport's message, so only the turn knows.
    const guardrailStopCode = guardrailTurn.stop
      ? guardrailTurn.stop.reason === EGRESS_REDACTION_UNAVAILABLE_REASON
        ? LIVE_DEGRADE_REDACTION_UNAVAILABLE
        : LIVE_DEGRADE_GUARDRAIL_BLOCKED
      : undefined;
    const flushDegradeReason = flushFailed ? (guardrailStopCode ?? laneDegradeReason ?? LIVE_DEGRADE_FALLBACK) : undefined;

    /**
     * TASK-1001 (OD-6) — the flush's REPETITION verdict, which nothing computed before.
     *
     * The counts existed: `turnRefusedRewrites` has been on the stats since TASK-939. What was
     * missing is a threshold, so a reader had a number with nothing to compare it to and every
     * repetitive flush looked like every healthy one. `repetitionPressureCode` owns the rule (and
     * the reasoning for the number) — this line only decides WHEN it is asked.
     *
     * Only on a flush that SUCCEEDED. On a failed flush there is no note for repetition to be a
     * property of, and `flushDegradeReason` already answers the only question worth asking.
     */
    const repetitionDegradeReason = flushFailed
      ? undefined
      : repetitionPressureCode({
          refusedRewrites: turnRefusals.length,
          droppedSentences: turnDroppedSentences,
          // TASK-1001 (wave 2) — the third granularity of the same behaviour: a paragraph re-said in
          // another section. Flagged rather than dropped, so this sum is where its pressure shows.
          crossSectionDuplicates: turnCrossSectionDuplicates,
        });

    /**
     * What the admin live console's stats snapshot reports as this flush's reason.
     *
     * A FAILED flush keeps its own code: "there is no note" outranks "the note repeats itself",
     * and the two are mutually exclusive above anyway. Otherwise this is the one case where the
     * field describes a note that EXISTS — which is precisely the case that was invisible.
     */
    const statsDegradeReason = flushDegradeReason ?? repetitionDegradeReason;

    const payload: LiveSummaryEventDto = {
      consultationId,
      runningSummary,
      sections,
      entities,
      // Additive and OMITTED when empty, so a tenant whose lane runs no important-findings node
      // sees a byte-identical payload to the one it saw before Lane N.
      ...(findings.length > 0 ? { findings } : {}),
      lastSegmentId: session.lastSegmentId,
      ...(groundedness ? { groundedness } : {}),
      // attach the AD-1 stats when present; omit the envelope
      // entirely on a stats-less flush (TEXT failure / legacy cache hit) so the
      // feed degrades cleanly rather than publishing an empty metadata block.
      // The session's agent identity, additively, under the same
      // optional envelope. Emitted only when a GOVERNED tier resolved: on the
      // code-default tier there is no agent identity to report, and inventing a
      // metadata block there would change the published shape for a tenant that
      // configured nothing (the C3 behavior-identical invariant).
      ...(textStats || agentMetadata
        ? { metadata: { ...(textStats ? { stats: textStats } : {}), ...(agentMetadata ? { agent: agentMetadata } : {}) } }
        : {}),
      ...(vitals ? { vitals } : {}),
      ...(textFailed ? { textFailed: true } : {}),
      // TASK-946 D6 — additive and OMITTED on a healthy flush, so a consumer that never looks at
      // them sees the payload it saw before this ticket.
      ...(flushFailed ? { flushFailed: true } : {}),
      ...(flushDegradeReason ? { degradeReason: flushDegradeReason } : {}),
      updatedAt: new Date().toISOString(),
    };

    // TASK-932 R-16a — remember what the LIVE lane produced, per node, for the durable
    // finalizer to bind at stop. Captured HERE and not inside `runGraphLane`: this is the point
    // at which this flush's generation has won every staleness check, so what is recorded is
    // what the clinician actually saw.
    if (graph) this.captureLiveNodeOutputs(session, graph.run);
    // TASK-939 R11 — the cursor advances HERE, past the last staleness check and immediately before
    // the payload becomes the session's last-good. Content and cursor now move together or not at
    // all, so a superseded generation can no longer strand the transcript it consumed.
    if (cursorAdvanceTo !== null) session.flushedTranscriptCount = cursorAdvanceTo;
    // TASK-1000 OD-5 — a flush that CONSUMED transcript is the signal that the shrink worked, so
    // the window reopens to full width for the next one. Keyed on the cursor having advanced
    // rather than on `!textFailed`: a flush that failed for an unrelated reason (a provider
    // outage) must not widen the window back while the truncation that shrank it is unresolved.
    if (cursorAdvanceTo !== null && session.deltaShrinkFactor !== 1) {
      this.logger.log({
        message: 'Live summary recovered after an output truncation — restoring the full transcript delta window',
        consultationId,
        previousDeltaShrinkFactor: session.deltaShrinkFactor,
      });
      session.deltaShrinkFactor = 1;
    }
    session.lastPayload = payload;
    await this.safePublish(consultationId, payload);
    // TASK-1050 W2g — relay what TEXT said about this flush (warn / unverified / block), once per
    // (consultation, checkId, itemId, policyVersion). A flush that relayed a NEW notice writes the
    // snapshot now rather than at the next throttle tick, so the record carries it.
    const relayedNotices = await this.relayGuardrailNotices(session, guardrailTurn);
    await this.persistDurableSnapshot(session, payload, { force: relayedNotices > 0 });
    // TASK-999 (D-2(c)) — persist what this flush detected, under the snapshot row the line
    // above just wrote. AFTER it, because that is what mints `session.snapshotId`; on a tick the
    // snapshot throttle skipped there is no row yet, and the entities simply wait — they are
    // republished on every subsequent flush and land at the first tick that has one.
    await this.persistFlushEntities(session, payload);
    // the per-SECTION plane, ADDITIVE to the whole-document
    // payload above so every existing consumer is untouched. Only in graph mode:
    // the legacy engine's contract is "one document, global offsets", and
    // emitting section patches from it would claim a granularity it does not have.
    if (graph) {
      const reconciled = await this.publishSectionPatches(session, {
        sections,
        runningSummary,
        entities,
        findings,
        groundedness,
        template,
        generation: myGeneration,
        // TASK-939 — only the sections this turn changed.
        writes: turnWrites,
        // TASK-891 B5 — WHY this flush produced nothing, when it produced nothing. The
        // summary node's own reason wins over any other node's: it is the one that
        // decides whether there is a note at all. TASK-946 D6 — as a CODE.
        degradeReason: laneDegradeReason,
      });

      // TASK-939 R10 — fold the clinician's CONFIRMED text back into the session's last-good note.
      //
      // `session.lastPayload` is what the NEXT turn's prompt is built from, and it was assigned
      // unconditionally from this flush's MACHINE output a few lines above — including for sections
      // the store had just refused to overwrite because a clinician owned them. The row was
      // protected; the conversation with the model was not, so it kept being shown its own
      // superseded text and kept re-proposing over the edit. The facilitator's "live adjustments"
      // step requires the opposite: once the clinician has corrected a section, that correction is
      // what the assistant works from.
      //
      // Mutating the already-published payload is deliberate and safe: the console never saw a
      // patch for a refused section (none was published), so it is still rendering the confirmed
      // text it already holds. The only consumer this corrects is the next prompt.
      if (reconciled.size > 0) {
        const corrected = payload.sections.map((section, idx) => (reconciled.has(idx) ? { ...section, content: reconciled.get(idx)! } : section));
        payload.sections = corrected;
        payload.runningSummary = buildRunningSummary(corrected);
        session.lastPayload = payload;
      }
    }

    session.flushCount += 1;
    // PHI-safe metrics (P2): sizes/latencies/counts only — never transcript or summary text.
    this.logger.log({
      message: 'Live summary flush',
      consultationId,
      generation: myGeneration,
      flushCount: session.flushCount,
      // TASK-939 — sizes and counts only, never text. `noteChurnChars: 0` is the healthy line: the
      // turn added without rewriting anything the clinician had already read.
      noteChurnChars: this.noteChurnChars(priorSections, sections),
      turnSectionsAppended: turnWrites.filter((write) => write.mode === 'append').length,
      turnSectionsRewritten: turnWrites.filter((write) => write.mode === 'replace').length,
      turnRefusedRewrites: turnRefusals.length,
      // TASK-1001 — the other half of the repetition measurement: a refused rewrite and a dropped
      // sentence are the same model re-saying itself, at two granularities. Counts only.
      turnDroppedSentences,
      // TASK-1001 (wave 2) — runs flagged as already carried by ANOTHER section. Flagged, never
      // dropped; a count, never the text.
      turnCrossSectionDuplicates,
      // TASK-1022 (D-GROUND) — reference-only sentences dropped from current-visit sections. Count only.
      turnUngroundedSentences,
      // TASK-1092 NL — section writes carrying Indic script (detection only). A count, never the text.
      turnScriptWrites,
      // `turnDegraded` stays what it was (the turn contract fell back to a whole-document
      // rewrite); pressure is reported as its own code so the two cannot be confused.
      turnDegraded,
      ...(repetitionDegradeReason ? { repetitionPressure: repetitionDegradeReason } : {}),
      // TASK-946 D6 — the flush's own verdict, beside the two stage flags. `turnDegraded` is a
      // quality signal about a SUCCESSFUL flush; this is the one that says there is no note.
      flushFailed,
      ...(flushDegradeReason ? { degradeReason: flushDegradeReason } : {}),
      textLatencyMs,
      nlpLatencyMs,
      textFailed,
      nlpFailed,
      entityCount: entities.length,
      // PHI-safe: a COUNT of findings, never a finding.
      findingCount: findings.length,
      sectionCount: sections.length,
      summaryChars: runningSummary.length,
      staleDropCount: session.staleDropCount,
      truncatedDeltaCount: session.truncatedDeltaCount,
      // Verdict + latency only (PHI-safe; never the flagged text).
      groundednessVerdict: groundedness?.verdict,
      groundednessLatencyMs,
    });

    // Mirror the same PHI-safe metrics into Redis so the admin
    // live console can observe this (possibly cross-instance) session.
    await this.publishStats(session, {
      generation: myGeneration,
      textLatencyMs,
      nlpLatencyMs,
      textFailed,
      nlpFailed,
      entityCount: entities.length,
      sectionCount: sections.length,
      summaryChars: runningSummary.length,
      // TASK-891 B4 — WHICH node degraded and why, beside the two boolean stage flags.
      // Empty on a clean flush and on the legacy engine, which has no nodes.
      nodeDegrades: graph ? graph.run.events.map(({ nodeId, type, status, reason }) => ({ nodeId, type, status, reason })) : [],
      // TASK-939 R7 — the defect, measured. Computed from the note BEFORE and AFTER this turn
      // rather than from the writes, so it reports what a reader actually experienced and cannot
      // be satisfied by a write that claims to be an append while replacing.
      noteChurnChars: this.noteChurnChars(priorSections, sections),
      turnSectionsAppended: turnWrites.filter((write) => write.mode === 'append').length,
      turnSectionsRewritten: turnWrites.filter((write) => write.mode === 'replace').length,
      turnRefusedRewrites: turnRefusals.length,
      turnDegraded,
      // TASK-946 D6 — the flush verdict and its PHI-safe reason code.
      flushFailed,
      // TASK-1001 (OD-6) — `repetition_pressure` on a successful flush; see `statsDegradeReason`.
      ...(statsDegradeReason ? { degradeReason: statsDegradeReason } : {}),
    });

    // Emit the ordered per-flush trajectory. Non-fatal: a
    // trajectory failure NEVER breaks the live flush (recordFlushTrajectory
    // swallows + logs). Runs after the payload is published/persisted.
    await this.recordFlushTrajectory(session, {
      textStats,
      textFailed,
      textLatencyMs,
      textRepaired,
      repairStats,
      repairLatencyMs,
      // C4: the TOOL_CALL step records exactly the calls this flush made — a
      // plan-disabled extraction records no step (it did not run).
      nlpRan,
      nlpFailed,
      nlpLatencyMs,
      groundedness,
      groundednessLatencyMs,
    });

    return payload;
  }

  /**
   * run one flush through the GRAPH EXECUTOR and project the result
   * onto the same locals the legacy path produces.
   *
   * The projection is the point. Everything downstream of this method — entity
   * grounding, the groundedness gate, publish, durable snapshot, stats and the
   * trajectory — is SHARED between the two engines, so a trajectory diff between
   * them isolates exactly one variable: how the note and the entities were
   * produced. If the projection were lossy, the parity evidence would be too.
   *
   * Returns `'stale'` when a newer flush superseded this one (the caller drops
   * the generation), or `null` when the lane could not be walked at all — in
   * which case the caller falls through to the legacy path rather than
   * publishing an empty note.
   */
  private async runGraphLane(
    session: LiveSession,
    lane: RealtimeLane,
    ctx: {
      /**
       * Builds the TEXT prompt from a node's BOUND `sourceText`.
       *
       * A function, not a prebuilt string, because the whole point of task 5 is
       * that a step's input comes from its declared port. On the platform lane
       * the bound value IS `delta || transcript`, so the bytes are identical to
       * legacy — but on a tenant lane whose generation node is wired to something
       * else, the prompt follows the wiring instead of silently ignoring it.
       *
       * TASK-1001 — and from whether the tenant's OUTPUT-LANGUAGE policy fragment is selected for
       * the agent this node runs, which only the node knows: selected ⇒ the frame states no
       * language (the tenant's text owns it); not selected ⇒ it states the platform default.
       */
      buildPrompt: (sourceText: string, policySelected: boolean) => LivePromptParts;
      agent: FrozenLiveAgentSnapshot;
      template: ResolvedDocumentTemplate;
      signal: AbortSignal;
      isStale: () => boolean;
      /**
       * TASK-939 — the note BEFORE this turn. The turn contract folds a contribution onto it, so
       * the lane needs what is already written; passed in rather than re-read so the graph and
       * legacy branches fold against byte-identical input.
       */
      priorSections: readonly LiveSummarySectionDto[];
      /**
       * TASK-943 — the run's expression/prompt context, computed ONCE per flush by the caller. The
       * lane evaluates its `core.condition` guards against it AND every `core.agent` renders its
       * instruction from its `trigger` root; without that root the seeded agents' clinical
       * variables (`{ path: 'trigger.context.*' }`) were all unresolvable and every node degraded
       * on the first one, so no note was ever produced.
       */
      runContext: Record<string, ExpressionValue>;
      /** TASK-1022 (D-GROUND) — the turn's grounding input for `applyTurn` (see `runFlush`). */
      grounding?: TurnGrounding;
    },
  ): Promise<GraphFlushProjection | 'stale' | null> {
    // Honour the session's frozen tool plan on the PLATFORM lane. A tenant graph
    // governs itself through each node's own `enabled` config; the platform lane
    // has no author, so the plan is what expresses "this tenant disabled NER" —
    // and without this overlay, enabling the graph executor would silently
    // re-enable a tool a tenant had turned off.
    const effectiveLane = lane.source === 'platform-default' ? this.applyToolPlanToPlatformLane(lane, ctx.agent) : lane;

    let textLatencyMs = 0;
    let textStats: LiveSummaryStatsDto | null = null;
    let textRepaired = false;
    let repairLatencyMs = 0;
    let repairStats: LiveSummaryStatsDto | null = null;
    let parsedSections: LiveSummarySectionDto[] = [];
    // TASK-939 — what this turn changed, and what it refused. Captured in the closure beside
    // `parsedSections` for the same reason: the projection below is built after the run, and these
    // are produced inside the capability.
    let turnWrites: TurnSectionWrite[] = [];
    let turnRefusals: TurnRefusal[] = [];
    // TASK-1001 (Phase 5) — already-recorded sentences this turn's additions carried, dropped
    // by the append guard. A count: what repeats is clinical text and never leaves this scope.
    let turnDroppedSentences = 0;
    // TASK-1001 (wave 2) — cross-section runs flagged by the turn contract; see the flush's own local.
    let turnCrossSectionDuplicates = 0;
    // TASK-1022 (D-GROUND) — see the flush's own local.
    let turnUngroundedSentences = 0;
    // TASK-1092 NL — section writes carrying Indic script this turn (detection only).
    let turnScriptWrites = 0;
    let turnDegraded = false;
    /**
     * A3 — the candidates the document node was allowed to run this turn, captured for PROVENANCE.
     *
     * The session's frozen snapshot (`ctx.agent`) answers "which agent was resolved when recording
     * started", which on a department with a `core.condition` visit-type split is the DEFAULT
     * branch's agent — the new-visit one. The turn may have run the other branch, and `stats
     * .agent_slug` said so while `metadata.agent` kept naming the default. Same object, two
     * different agents. This is the half that was missing.
     */
    let turnCandidates: readonly ResolvedTextCandidate[] | undefined;

    const capabilities: RealtimeCapabilities = {
      // task 14 / — capture PRODUCES the transcript.
      // The declared `out: transcript` port was design intent the durable
      // activity never kept (it emits `{action, consultationId}`), which left the
      // consultation palette with no producer of `transcript` and made
      // `extractEntities`' required input unsatisfiable. Here it is real: the
      // value is the live ASR stream this session ingested.
      transcribe: async () => ({
        transcript: session.pendingGraphTranscript ?? '',
        segments: session.pendingGraphSegments ?? [],
        audio: session.pendingGraphAudio ?? {},
      }),

      // TASK-930 (G-1) — WHICH capability a `core.agent` runs is a property of the AGENT, and a
      // slug-form reference carries no task, so the host must resolve it. Without this the lane
      // fell back to TEXT_GENERATION for every node: the ASR and NER nodes of the seeded graphs
      // generated notes instead of transcribing and extracting.
      resolveAgent: async (ref) => this.resolveRealtimeAgentView(ref, session.tenantId),

      generateDocument: async (input, signal) => {
        // TASK-876 — a `core.agent` node names the agent it runs. Resolved HERE (the host),
        // once per call: explicit slug + version pin, FAIL CLOSED on drift or an unresolvable
        // slug — the throw degrades the node with a named reason and nothing is generated on
        // the tenant default in its place. A legacy summary node carries no ref and keeps the
        // assigned-agent path inside `callText`.
        const textAgent = await this.resolveRealtimeTextAgent(input, session.tenantId);
        // A3 — the primary plus every fallback the call may switch to, in the order `callText`
        // walks them. WHICH of them served is read back off the stats below, because that is the
        // one field that already knows.
        if (textAgent) turnCandidates = [textAgent.spec.primary, ...textAgent.spec.fallback.chain];
        // Built from the node's BOUND `sourceText`, not from an expression this
        // method happened to have in scope. On the platform lane that bound value
        // IS `delta || transcript`, so the prompt bytes are identical to legacy —
        // parity by construction, not by coincidence.
        //
        // TASK-1001 — built AFTER the agent resolves (it used to be the first line), because the
        // frame's language step depends on whether this agent's output-language policy fragment is
        // selected. Asked of the PRIMARY: it is the candidate that serves unless it fails, and the
        // prompt is built once for the whole fallback walk. The assigned-agent path
        // (`textAgent` undefined) serves a single-template snapshot, so nothing can be selected.
        const promptParts = ctx.buildPrompt(
          input.sourceText,
          textAgent
            ? outputLanguagePolicySelected(textAgent.spec.primary, textAgent.overrides, ctx.runContext.trigger as Readonly<Record<string, unknown>>)
            : false,
        );
        // TASK-939 OD-2(a) — the TURN schema, derived per call. `responseFormat` is the only field
        // the call path reads off `compiled`, and the committed one is a persisted artifact the
        // durable finalisation path decodes against, so it is spread rather than mutated.
        const turnCompiled: CompiledDocumentTemplate = {
          ...ctx.template.compiled,
          responseFormat: buildTurnResponseFormat(ctx.template.compiled),
        };
        // The TEXT wait is reported for a FAILED call too — see the legacy branch.
        const textStartedAt = Date.now();
        const outcome = await this.withDeltaShrinkOnTruncation(session, () =>
          generateJsonWithRepair<AppliedTurn, LiveSoapCall>({
            generate: async (retry) => {
              const startedAt = Date.now();
              const { text, stats, structured } = await this.callText(
                promptParts,
                session.tenantId,
                signal,
                retry?.corrective,
                ctx.agent,
                turnCompiled,
                textAgent,
                session.consultationId,
                ctx.runContext.trigger as Readonly<Record<string, unknown>>,
                retry !== undefined,
              );
              return { text, stats, structured, latencyMs: Date.now() - startedAt };
            },
            parseStrict: (text) => {
              const turn = parseTurnJson(text, ctx.template.compiled);
              return turn ? applyTurn(ctx.priorSections, turn, ctx.template.compiled, ctx.grounding) : null;
            },
            parseTolerant: (call) => {
              // DEGRADE to the pre-ticket whole-document behaviour — see `wholeDocumentAsTurn`.
              const asJson = parseDocumentJson(call.text, ctx.template.compiled);
              const parsed = asJson && asJson.length > 0 ? asJson : parseDocumentSections(call.text, ctx.template.compiled);
              turnDegraded = true;
              return wholeDocumentAsTurn(parsed, ctx.template.compiled, ctx.grounding);
            },
            // TASK-939 — see the legacy branch: a well-formed whole-document response is usable via
            // the degrade path, so it must not trigger a second model call.
            shouldRepair: (first) =>
              first.structured && looksLikeJsonObject(first.text) && parseDocumentJson(first.text, ctx.template.compiled) === null,
            // TASK-1000 — THIS is the path the reported consultation took (the graph executor is
            // enabled on dev). A cut-off STRUCTURED generation raises rather than degrading, so the
            // node fails and the prior note stands instead of section 0 being replaced by the
            // fragment. See the legacy branch for why `structured` is part of the condition.
            isTruncated: (call) => call.structured && call.stats?.stop_reason === 'length',
          }),
        ).catch((error: unknown) => {
          textLatencyMs = Date.now() - textStartedAt;
          throw error;
        });

        const [firstCall, repairCall] = outcome.calls;
        textLatencyMs = firstCall.latencyMs;
        textStats = firstCall.stats;
        textRepaired = outcome.repaired;
        if (repairCall) {
          repairLatencyMs = repairCall.latencyMs;
          repairStats = repairCall.stats;
        }
        // TASK-1092 NL — the writes stand as the model wrote them (detection only, see the flush).
        parsedSections = outcome.value.sections;
        turnWrites = outcome.value.writes;
        turnScriptWrites = countScriptWrites(turnWrites);
        turnRefusals = outcome.value.refusals;
        turnDroppedSentences = outcome.value.droppedSentenceCount;
        turnCrossSectionDuplicates = outcome.value.crossSectionDuplicateCount;
        turnUngroundedSentences = outcome.value.ungroundedSentenceCount ?? 0;
        return {
          text: buildRunningSummary(parsedSections),
          sections: parsedSections,
          stats: firstCall.stats,
          repaired: outcome.repaired,
        };
      },

      // Lane R (R1) — the live GRAMMAR pass. Reads the node's own config (the prompt binding)
      // and the entities the SAME flush already produced, so it costs one model call and no
      // second NER round trip.
      proposeCorrections: async (input, signal) => this.proposeCorrections(input, session.consultationId, signal),

      // Lane N — IMPORTANT FINDINGS, by the TENANT'S OWN instruction. Same shape as the grammar
      // pass and for the same reason: the instruction is bound to the node, so what counts as
      // important is a per-tenant, per-node decision and never a constant in this service.
      extractFindings: async (input, signal) =>
        this.extractImportantFindings(input, signal, session.consultationId, await this.entityHygieneFor(session)),

      extractEntities: async (input, signal) => {
        // ONE executor, ONE HTTP call — `vitals` is a projection of the same
        // `nlp.classify-tokens` response, exactly as it always was.
        const result = await this.toolRegistry.extraction().execute({ sourceText: input.sourceText, tenantId: input.tenantId }, signal);
        const vitalsEnabled = this.toolRegistry.isEnabled(ctx.agent.toolPlan, 'vitals');
        const nerEnabled = this.toolRegistry.isEnabled(ctx.agent.toolPlan, 'ner');
        const entities = nerEnabled ? result.entities : [];
        // The note generation that follows takes an order of magnitude longer than NER, so the
        // entities go out NOW, on the note the clinician already has.
        await this.publishEarlyEntities(session, entities, ctx.isStale);
        return { entities, vitals: vitalsEnabled ? result.vitals : undefined };
      },
    };

    let run: RealtimeRunResult;
    try {
      run = await runRealtimeLane({
        lane: effectiveLane,
        consultationId: session.consultationId,
        tenantId: session.tenantId,
        capabilities,
        isStale: ctx.isStale,
        signal: ctx.signal,
        runContext: ctx.runContext,
      });
    } catch (error) {
      // A BINDING error is a contract violation in the tenant's graph, not a bad
      // day for a model. It must be LOUD and it must not silently downgrade to a
      // note produced some other way — which is why the caller falls back to the
      // legacy engine and this is logged at ERROR.
      this.logger.error({
        message: 'Realtime lane could not be wired — falling back to the legacy flush for this session',
        consultationId: session.consultationId,
        laneSource: lane.source,
        definitionSlug: lane.definitionSlug,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    if (ctx.isStale()) return 'stale';

    // TASK-932 — a guard expression that could NOT be evaluated took `else`. Loud, because the
    // note a fallen-through condition produces is indistinguishable from the note the intended
    // branch would have produced: only this line says which one the clinician is reading.
    for (const evaluation of run.branchEvaluations) {
      if (evaluation.errors.length === 0) continue;
      this.logger.warn({
        message: 'Realtime branch guard could not be evaluated — the condition fell through to `else`',
        consultationId: session.consultationId,
        nodeId: evaluation.nodeId,
        handle: evaluation.handle,
        visitType: session.visitType ?? null,
        // PHI-safe: a branch KEY and the evaluator's own message. Never the context it read.
        errors: evaluation.errors,
      });
    }

    // Degrade is NEVER silent: every non-success outcome is published to the
    // clinician's control channel as a typed event. Silent degradation to an
    // empty note is exactly why the 2026-08-25 outage went unnoticed for hours.
    if (run.events.length > 0) {
      await this.publishDegradeEvents(session, run);
    }

    // Read the outcomes back by CAPABILITY, never by node type. Since TASK-893 every realtime
    // node is a `core.agent` and the type says nothing about what it did, so a type match would
    // read the transcription node's output as the note. The outcome's own `capability` is what
    // RAN and wins; the lane-derived expectation covers the outcomes that never got that far
    // (a degraded or timed-out node carries no capability, and `textFailed` / `nlpFailed` are
    // exactly the flags that have to attribute those).
    const expected = realtimeCapabilityIndex(effectiveLane);
    const ranAs = (o: RealtimeRunResult['outcomes'][number], capability: RealtimeCapabilityKey): boolean =>
      (o.capability ?? expected.get(o.nodeId)) === capability;
    // TASK-932 — a `core.condition` split gives ONE capability several nodes, and all but the
    // taken one are `skipped`. Taking the first match would read the branch the graph routed
    // AROUND: on a revisit that is `n_summary_new`, whose skipped outcome carries no sections,
    // so the clinician would get an empty note while `n_summary_revisit` succeeded beside it.
    // Prefer the outcome that actually ran; fall back to the first so a lane in which every
    // node of a capability skipped still reports a skip, exactly as it did before.
    const ran = (capability: RealtimeCapabilityKey) =>
      run.outcomes.find((o) => ranAs(o, capability) && o.status !== 'skipped') ?? run.outcomes.find((o) => ranAs(o, capability));
    const summarize = ran('generateDocument');
    const extract = ran('extractEntities');
    const extractOutput = extract?.status === 'succeeded' ? extract.output : undefined;
    // Lane N — IMPORTANT FINDINGS. No handler produces this capability since the `core.*`
    // retirement removed `agent.important_findings`, so this stays empty until one does; the
    // lookup is kept keyed on the capability rather than deleted so wiring a handler is enough.
    const findingsNode = ran('extractFindings');
    const findingsOutput = findingsNode?.status === 'succeeded' ? findingsNode.output : undefined;
    const turnAgent = this.turnAgentIdentity(turnCandidates, textStats);

    return {
      sections: summarize?.status === 'succeeded' ? parsedSections : [],
      runningSummary: summarize?.status === 'succeeded' ? buildRunningSummary(parsedSections) : '',
      // TASK-939 — only the sections this turn changed. A node that did not succeed contributes no
      // writes, so a degraded generation can never be mistaken for "the turn had nothing to say".
      turnWrites: summarize?.status === 'succeeded' ? turnWrites : [],
      turnRefusals: summarize?.status === 'succeeded' ? turnRefusals : [],
      turnDroppedSentences: summarize?.status === 'succeeded' ? turnDroppedSentences : 0,
      turnCrossSectionDuplicates: summarize?.status === 'succeeded' ? turnCrossSectionDuplicates : 0,
      turnUngroundedSentences: summarize?.status === 'succeeded' ? turnUngroundedSentences : 0,
      turnScriptWrites: summarize?.status === 'succeeded' ? turnScriptWrites : 0,
      turnDegraded: summarize?.status === 'succeeded' ? turnDegraded : false,
      textFailed: summarize !== undefined && summarize.status !== 'succeeded' && summarize.status !== 'skipped',
      textLatencyMs,
      textStats,
      textRepaired,
      repairLatencyMs,
      repairStats,
      entities: (extractOutput?.entities as LiveSummaryEntityDto[] | undefined) ?? [],
      findings: (findingsOutput?.findings as LiveSummaryEntityDto[] | undefined) ?? [],
      vitals: extractOutput?.vitals as LiveSummaryVitalsDto | undefined,
      nlpRan: extract !== undefined && extract.status !== 'skipped',
      nlpFailed: extract !== undefined && extract.status !== 'succeeded' && extract.status !== 'skipped',
      nlpLatencyMs: extract?.durationMs ?? 0,
      // A3 — the identity of the agent that ACTUALLY RAN this turn. Undefined when the node ran on
      // the session's assigned agent (no `core.agent` binding), where the frozen snapshot already
      // is the right answer.
      ...(turnAgent ? { turnAgent } : {}),
      run,
    };
  }

  /**
   * A3 — WHICH agent served this turn, as a provenance block.
   *
   * `stats.agent_slug` is stamped by `callTextCandidate` from the candidate it actually ran, so it
   * already distinguishes the primary from a fallback that took over after an outage. It is also
   * only a slug. This pairs it back with the resolved candidate to recover the version pin, so a
   * reader of `metadata.agent` gets the same identity `metadata.stats.agent_slug` names instead of
   * a second, contradicting one.
   *
   * Returns undefined — never a guess — when no candidate was bound, or when the served slug
   * matches none of them (a shape that should be impossible, and must not be papered over with
   * "probably the primary").
   */
  private turnAgentIdentity(
    candidates: readonly ResolvedTextCandidate[] | undefined,
    stats: LiveSummaryStatsDto | null,
  ): LiveSummaryAgentDto | undefined {
    if (!candidates || candidates.length === 0) return undefined;
    const served = stats?.agent_slug ? candidates.find((candidate) => candidate.agent.slug === stats.agent_slug) : candidates[0];
    if (!served) return undefined;
    return {
      // `versionId` IS the agent row id — agent rows ARE versions (see `ResolvedAgent.agentVersionId`).
      id: served.agent.versionId,
      // An agent has no display name distinct from its slug on this path; the slug is its real
      // name, not a placeholder standing in for one.
      name: served.agent.slug,
      slug: served.agent.slug,
      // For a `core.agent` the immutable prompt artifact is the AGENT VERSION, not a PromptVersion
      // row: the instruction bytes live on `compiledConfig`. So the pin reported here is that
      // version — which is what a reader has to re-resolve to see the prompt this turn ran.
      promptTemplateId: served.agent.versionId,
      promptVersionNumber: served.agent.versionNumber,
      resolvedFrom: 'agent',
    };
  }

  /**
   * persist and stream this flush's sections.
   *
   * Two things happen per section, in this order: the row is written under
   * per-section OCC (so a CONFIRMED section a clinician touched is never
   * overwritten), and the accepted patch is published as a `section.patch` event.
   * A REFUSED write publishes nothing — the clinician's own text is already what
   * the feed shows, and re-broadcasting the model's rejected version would make
   * the panel flicker between the two.
   *
   * Annotations are RE-ANCHORED to section-local offsets first. That is the whole
   * fix: the global offsets on the whole-document payload are valid only while
   * there is exactly one document rebuilt whole each flush, and the moment
   * sections stream independently an earlier section growing invalidates every
   * offset after it.
   *
   * Never throws. Section persistence is additive to a feed the clinician is
   * already reading; losing it must not lose the flush.
   */
  private async publishSectionPatches(
    session: LiveSession,
    ctx: {
      sections: LiveSummarySectionDto[];
      runningSummary: string;
      entities: LiveSummaryEntityDto[];
      /** Lane N — annotated under their own `finding` kind, never merged into `entities`. */
      findings: LiveSummaryEntityDto[];
      groundedness?: LiveSummaryGroundednessDto;
      template: ResolvedDocumentTemplate;
      generation: number;
      /**
       * TASK-891 B5 — PHI-safe reason this flush's realtime lane did not produce a note.
       * Only consulted when there are NO sections to write; a flush that produced content
       * publishes content, whatever else degraded alongside it.
       */
      degradeReason?: string;
      /**
       * TASK-939 — the per-section writes THIS turn implies, each carrying its own mode. Only these
       * sections are written and published: a section the turn said nothing about produces no
       * write, no row, no patch and no render churn, which is the whole point of the additive
       * contract.
       */
      writes: readonly TurnSectionWrite[];
    },
  ): Promise<Map<number, string>> {
    // TASK-939 R10 — sections whose AUTHORITATIVE body differs from what this flush produced,
    // keyed by render ordinal. Today that is exactly the clinician-CONFIRMED ones a replace was
    // refused on; the caller folds them back into the session's last-good note so the NEXT turn's
    // prompt shows the clinician's text instead of the machine's superseded version.
    const reconciled = new Map<number, string>();

    // TASK-1000 — this gate STAYS `sections.length === 0`, and the reason is worth recording.
    //
    // The plan for this ticket called for relaxing it so a degrade reason publishes whenever one
    // exists. That would have been a worse bug than the one being fixed: `publishSectionDegrade`
    // emits `state: 'empty', content: ''` for EVERY section, which is correct only when there is
    // no note to show. A truncated flush now keeps the PRIOR note, so firing it here would blank
    // a standing note on the clinician's screen to report that an update failed.
    //
    // The failure still reaches the clinician, on the channel that can carry it without
    // destroying content: the whole-document payload's `flushFailed` + `degradeReason`
    // (`output_truncated`), published below by the caller.
    if (ctx.sections.length === 0) {
      await this.publishSectionDegrade(session, ctx.template, ctx.degradeReason);
      return reconciled;
    }
    // A turn that touched nothing publishes nothing — and is NOT a degrade: the note stands as it
    // was, which for a stretch of transcript with no clinical content is the correct outcome.
    if (ctx.writes.length === 0) return reconciled;

    // The document this lane is producing. One document today; the key is what
    // makes a second one addressable without reshaping anything.
    const documentKey = ctx.template.slug;
    const perSection = reanchorAnnotations(ctx.sections, ctx.runningSummary, ctx.entities, ctx.groundedness, ctx.findings);
    // The encounter these writes belong to: the store supersedes a row an earlier encounter wrote
    // (its draft, its lock) and refuses to let a late write touch a row a later encounter owns.
    const encounterSeq = await this.sessionEncounterSeq(session);

    for (const write of ctx.writes) {
      const { sectionKey, idx } = write;
      try {
        const result = await this.sections().applyFlushPatch({
          consultationId: session.consultationId,
          tenantId: session.tenantId,
          documentKey,
          sectionKey,
          title: write.title,
          idx,
          content: write.content,
          mode: write.mode,
          // Annotations are computed over the POST-turn section list and indexed by the section's
          // render ordinal, so they are addressed by `idx` rather than by the write's position in
          // this loop — only changed sections are written, so the two are no longer the same.
          annotations: perSection[idx],
          // TASK-1001 (wave 2) — the turn's `duplicate` flags, addressed into THIS WRITE's content.
          // The store re-bases them onto the body the write lands on and merges them with the
          // annotations above, so they are persisted on the row and published on the patch.
          ...(write.duplicates && write.duplicates.length > 0 ? { contentAnnotations: write.duplicates } : {}),
          ...(write.contradiction ? { contradiction: write.contradiction } : {}),
          documentTemplateVersionId: ctx.template.documentTemplateVersionId,
          generation: ctx.generation,
          encounterSeq,
          userId: session.userId ?? null,
        });

        if (result.applied === true) {
          await this.safeChannelPublish(this.channel(session.consultationId), JSON.stringify(result.patch));
        } else if (result.reason !== 'unavailable') {
          // TASK-939 R10 — a CONFIRMED section hands back its real body so the next prompt is
          // built from what the clinician wrote.
          if (result.current !== undefined) reconciled.set(idx, result.current);
          // PHI-safe: the refusal REASON, never the content that was refused.
          this.logger.log({
            message: 'Section patch refused',
            consultationId: session.consultationId,
            documentKey,
            sectionKey,
            reason: result.reason,
          });
        }
      } catch (error) {
        this.logger.warn({
          message: 'Section patch failed (non-fatal — the whole-document payload already published)',
          consultationId: session.consultationId,
          sectionKey,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return reconciled;
  }

  /**
   * TASK-891 B5 — tell the console that a flush FAILED, rather than leaving it to infer.
   *
   * ## The defect
   *
   * `case-note-column.tsx:120` renders `state === 'empty'` as a `<Skeleton />` — correctly,
   * because an unpopulated section of an in-progress note IS normal. But a node that failed
   * publishes NOTHING at all (this method's caller used to `return` on an empty section
   * list), so "still generating" and "generation failed" were the same pixels forever. The
   * owner watched that skeleton for ten minutes.
   *
   * ## What this publishes, and what it deliberately does not
   *
   * A transient `section.patch` per compiled section carrying `state: 'empty'`,
   * `revision: 0` and the reason. It writes NO row, takes NO version and touches the store's
   * staleness watermark not at all, so the CONFIRMED-is-never-overwritten-by-a-flush rule is
   * untouched — there is no write for it to govern. `revision: 0` is the second guard: the
   * DTO's mandatory "discard a patch whose revision is not greater than the one you hold"
   * rule makes this patch inert for any section a client already has content for, and
   * meaningful for exactly the sections that have never been written — which are the ones
   * showing the skeleton.
   *
   * Silent when nothing degraded: an empty section list with no reason is a flush that
   * legitimately had nothing to say (an empty transcript, a skipped node), not a failure.
   */
  private async publishSectionDegrade(session: LiveSession, template: ResolvedDocumentTemplate, degradeReason?: string): Promise<void> {
    if (!degradeReason) return;

    const titles = new Map(template.compiled.checklist.map((entry) => [entry.key, entry.title]));
    const updatedAt = new Date().toISOString();

    for (const [idx, sectionKey] of template.compiled.sectionKeys.entries()) {
      const patch: SectionPatchDto = {
        event: 'section.patch',
        consultationId: session.consultationId,
        documentKey: template.slug,
        sectionKey,
        title: titles.get(sectionKey) ?? sectionKey,
        idx,
        revision: 0,
        state: 'empty',
        content: '',
        documentTemplateVersionId: template.documentTemplateVersionId ?? null,
        degradeReason,
        updatedAt,
      };
      await this.safeChannelPublish(this.channel(session.consultationId), JSON.stringify(patch));
    }
  }

  /**
   * Overlay the session's frozen tool plan onto the PLATFORM lane.
   *
   * `ner`/`vitals` disabled ⇒ the extraction node is skipped, which is exactly
   * what the earlier flush did with the same plan. Without this, turning the
   * graph executor on would quietly re-enable a tool the tenant had turned off —
   * a behaviour change disguised as an engine change.
   */
  private applyToolPlanToPlatformLane(lane: RealtimeLane, agent: FrozenLiveAgentSnapshot): RealtimeLane {
    const extractionEnabled = this.toolRegistry.isEnabled(agent.toolPlan, 'ner') || this.toolRegistry.isEnabled(agent.toolPlan, 'vitals');
    if (extractionEnabled) return lane;
    return {
      ...lane,
      stages: lane.stages.map((stage) => ({
        ...stage,
        nodes: stage.nodes.map((node) => (node.type === 'consultation.extractEntities' ? { ...node, enabled: false } : node)),
      })),
    };
  }

  /**
   * TASK-932 — the run context every `core.condition` guard on this lane is evaluated against.
   *
   * ## Why this shape, exactly
   *
   * `{ trigger, vars, nodes }` is the run context TASK-864 §3.2 declares and the harness builds
   * in `WorkflowInterpreter._run_context`, where `trigger` is the `core.trigger` node's published
   * `context` — which is the RUN PAYLOAD, and the consultation run payload is
   * `{ context: { visit_type, current_department, ... } }`. That is why the seeded branch reads
   * `trigger.context.visit_type` and not `trigger.visit_type`, and it is why the nesting below is
   * a fact about the durable contract rather than a choice made here.
   *
   * ## What it deliberately does NOT carry
   *
   * `vars` is `{}` and `nodes` is `{}`. This lane executes neither `core.variable` nor the
   * condition itself, so there is nothing honest to put in either; a guard reading them errors
   * and the condition takes `else` OBSERVABLY (`RealtimeRunResult.branchEvaluations`) instead of
   * being answered from a cache that was never filled. The durable lane, which does run those
   * nodes, remains the place a graph expresses a condition over them.
   *
   * Only the keys the gateway actually resolved are present: an ABSENT `visit_type` must read as
   * "the gateway does not know", which the evaluator reports as `no such key`, and never as a
   * substituted default that would route a follow-up visit down the new-visit branch in silence.
   */
  /**
   * TASK-943 — the run context the realtime lane evaluates guards against AND every `core.agent`
   * renders its instruction from (its `trigger` root, via `buildPromptScope`).
   *
   * ## The defect this replaced
   *
   * This supplied exactly one variable, `visit_type`. The seeded `general-medicine-summarization`
   * agent binds NINE names to `trigger.context.*` (`seed/25-agents.ts`
   * `generalMedicinePromptVariables()`), and `core.agent` fails CLOSED on the first it cannot
   * resolve — correctly, because a clinical prompt carrying a literal `{{safe_age}}` is worse than
   * no note. So the realtime case note NEVER GENERATED: measured on a real 120 s recording, eight
   * flush generations produced eight `prompt_variable_unresolved` degrades and zero sections. It
   * also explains TASK-891's "`DocumentSection` holds 0 rows cluster-wide" better than that
   * ticket's own analysis did.
   *
   * ## Where each value comes from
   *
   * Six of the nine go through `buildPreSummaryVariables` — the SAME surface-neutral builder the
   * summary path uses — so the realtime and durable surfaces cannot drift on what an absent value
   * means. Its own rule is the one followed here: *"A surface that has no equivalent for a field
   * simply omits it and inherits v1's default — never a newly invented one."* The v2 data model
   * genuinely holds no patient demographics (`patientId` is an external reference with no local
   * demographic store), so `safe_age`/`safe_dob`/`safe_gender` resolve to the declared `Unknown`.
   *
   * The three names that builder does not carry are set here against the absence values the
   * workflow's OWN trigger-context schema declares for them
   * (`29-arcaai-agents-and-workflows.generated.ts`): `language` is the consultation language CODE
   * ("the v1 name of `language`"), `chief_complaint` is empty ("when the client supplies one"), and
   * `formatted_vitals` is `Not available` — UNLESS this session has extracted vitals of its own, in
   * which case they are reported. Claiming `Not available` while the session holds readings is a
   * falsehood, not a default.
   *
   * `formatted_previous_visits` stayed empty deliberately, and TASK-951 OD-5 ENDS that — see the
   * paragraph below.
   *
   * ## TASK-951 D-7 / OD-5 — what the CLIENT sent now reaches the prompt
   *
   * Two of these names had no source in the v2 data model when this method was written, and the
   * defaults above were the honest answer. They are no longer the honest answer: since TASK-951 a
   * client states `vitals` and `previous_case_notes` at `open`, HOPE validates them against the
   * tenant's own context schema and persists them as PRE context items, and this lane reads them.
   *
   *  - `formatted_vitals` prefers what the clinic MEASURED over what the session's NLP tool
   *    extracted from speech. The tool output is a model's reading of a conversation; the client's
   *    object is the reading itself, and where both exist the note should carry the measurement.
   *  - `formatted_previous_visits` is the client's history, newest first and bounded by the same
   *    cap the carried prior-visit summary uses. The old "empty by design" posture was a statement
   *    about the WARM-START pre-summary — feeding a previous NOTE into the next one is an input
   *    decision with clinical weight — and it is untouched: what is rendered here is material the
   *    client explicitly supplied AS prior-visit context, not something this lane went looking for.
   *
   * Absence is unchanged in every direction: no client kind, an unreadable one, or one that states
   * nothing all land on exactly the defaults documented above.
   *
   * ## BUG-1149 — flat AND nested, as the durable lane publishes it
   *
   * The durable `trigger` carries each key at the top level as well as under `context`
   * (`payload_refs.publish_trigger`), and the scope's `context` root is that `trigger` when the
   * agent pins no schema. This lane published the nested half only, so a prompt reading
   * `{{context.safe_age}}` rendered durably and degraded here on every flush, on either visit
   * branch. Same keys, same values: nothing reaches a prompt that the durable lane does not supply.
   */
  private async realtimeRunContext(session: LiveSession): Promise<Record<string, ExpressionValue>> {
    const client = await this.resolveClientContext(session);
    const clientVitals = client.vitals;
    // TASK-1020 — the same-day prequel and the client's lab results (see `carryContextPromise`).
    const carry = await (session.carryContextPromise ?? NO_CARRY_CONTEXT);
    // TASK-1001 (owner decision 2026-09-23) — the note's OUTPUT language, for `language_name`.
    const outputLanguage = platformOutputLanguage(await this.sessionPlatformOutputLanguage(session));

    const { visit_type: visitType, ...shared } = buildPreSummaryVariables({
      currentDepartment: await this.resolveDepartmentName(session),
      visitType: session.visitType,
      language: session.summaryLanguage,
      // The two the builder has always declared and this surface had no source for until a client
      // could state them at `open`. Passed THROUGH the builder rather than assigned after it, so
      // `safe_vitals` and `formatted_previous_visits` inherit v1's own `|| default` semantics
      // instead of a second copy of them, and an empty client history still reads as `''`.
      vitals: clientVitals,
      previousVisits: client.previousVisits,
      // TASK-1020 — v1's ninth name finally has a source; through the builder, so `''` stays its default.
      testResults: carry.testResults,
    });

    const context: Record<string, ExpressionValue> = {
      ...shared,
      // BUG-1149 — the builder's `Medical examination` is a v1 default for a visit type nobody knows.
      // Here an unknown visit stays ABSENT (see above): a guard reports `no such key` and a prompt
      // that requires it degrades by name, rather than telling the model a visit type no one stated.
      ...(session.visitType?.trim() ? { visit_type: visitType } : {}),
      // TASK-1001 (owner decision 2026-09-23) — `language_name` is the language the pre-summary is
      // WRITTEN in ("Write ALL bullet content in {{language_name}}"), so on this native lane it is
      // the resolved OUTPUT language, never the builder's reading of the SOURCE tag. The builder
      // itself is left alone: it backs the frozen v1-compat surface, byte-pinned by golden fixtures.
      //
      // It is the platform default, not a per-agent answer: this context is built ONCE per flush
      // and shared by every `core.agent` in the lane, before any of them has selected fragments. An
      // agent whose own policy fragment is selected states its language in its instruction; the
      // corpus bodies that carry such a fragment do not bind `language_name`.
      language_name: outputLanguage.name,
      // The general-medicine template's own names for the three the pre-summary list spells
      // differently (`language_name`, `safe_vitals`) or does not carry (`chief_complaint`).
      // `language` is the consultation's declared SOURCE tag (`ml-en` included) — what is spoken.
      language: (session.summaryLanguage ?? '').trim(),
      chief_complaint: '',
      formatted_vitals: clientVitals ?? formatVitalsForPrompt(session.lastPayload?.vitals) ?? shared.safe_vitals,
      // TASK-1020 — the same-day prequel, readable by every `core.agent` (`{{trigger.context.
      // same_day_prequel_summary}}`) and by every prompt fragment's `when` (`trigger.context.
      // same_day_prequel`). ALWAYS a boolean on this lane — a first visit is `false`, never absent.
      same_day_prequel: carry.sameDayPrequel.hasSameDayPrequel,
      same_day_prequel_summary: carry.sameDayPrequel.summary,
      // TASK-1181 OD-13…OD-17 — the clinician's DNA texts, the same values the durable handoff
      // carries, ALWAYS strings on this lane (`''` when gated off, unauthored, failed or not yet
      // loaded inside the cap). Only the two texts: no rule objects, no `dna_style_id` (OD-15).
      ...(await this.realtimeDnaTexts(session)),
    };

    return { trigger: { ...context, context }, vars: {}, nodes: {} };
  }

  /**
   * TASK-1181 OD-13 — the two DNA texts for one consultation row, through the handoff's own resolver
   * so the two lanes cannot drift on gates, tier chain or rendering. Never rejects.
   */
  private async loadRealtimeDnaTexts(consultation: ConsultationEntity | null): Promise<RealtimeDnaTexts> {
    try {
      const resolved = await this.resolveHandoffDnaContext(consultation);
      return {
        dna_style_text: typeof resolved.dna_style_text === 'string' ? resolved.dna_style_text : '',
        dna_redaction_rules_text: typeof resolved.dna_redaction_rules_text === 'string' ? resolved.dna_redaction_rules_text : '',
      };
    } catch (error) {
      this.logger.warn({
        message: 'DNA texts could not be resolved for the realtime lane — binding them empty',
        consultationId: consultation?.id ?? null,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return EMPTY_DNA_TEXTS;
    }
  }

  /**
   * TASK-1181 OD-17 — the session's DNA texts, waiting at most the governed
   * `consultation.realtime.dnaLoadCapMs` ({@link resolveDnaLoadCapMs}, read once at start) for the
   * start-time load. A load still in flight past the cap binds `''` for THIS flush; the promise stays
   * memoised, so a later flush gets the settled value without a second read.
   */
  private async realtimeDnaTexts(session: LiveSession): Promise<RealtimeDnaTexts> {
    const pending = session.dnaTextsPromise;
    if (!pending) return EMPTY_DNA_TEXTS;
    const capMs = await (session.dnaLoadCapMsPromise ?? CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<RealtimeDnaTexts>((resolve) => {
      timer = setTimeout(() => resolve(EMPTY_DNA_TEXTS), capMs);
    });
    try {
      return await Promise.race([pending, cap]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * TASK-1181 OD-17 — the governed DNA-load cap for one tenant (tenant → SYSTEM through the effective
   * settings facade, as `stopNerTimeoutMs`), clamped into the descriptor's bounds. Never throws: an
   * unwired facade, an absent row or a failing read all mean the 2 s default — a settings outage must
   * not slow or fail a flush.
   */
  private async resolveDnaLoadCapMs(tenantId: string | undefined): Promise<number> {
    if (!this.effectiveSettings || !tenantId) return CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT;
    try {
      const stored = storedNumber(await this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY, { tenantId }));
      if (stored === undefined) return CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT;
      return Math.min(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX, Math.max(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MIN, stored));
    } catch (error) {
      this.logger.warn({
        message: 'consultation.realtime.dnaLoadCapMs could not be resolved — using the default',
        tenantId,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT;
    }
  }

  /**
   * TASK-1020 — the same-day prequel and the client's lab results for one consultation row. Shared
   * by the realtime lane (resolved once at start) and the handoff (resolved from the row after
   * `stop()`), so both lanes read one fact the same way. Never rejects.
   */
  private async loadCarryContext(
    consultationId: string,
    consultation: SameDayPrequelSubject | null | undefined,
    options: { withEarlierEncounters?: boolean } = {},
  ): Promise<LiveCarryContext> {
    try {
      // The block's time in the tenant's day zone (`consultation.appointmentDay.timeZone`), not UTC.
      const timeZone = await resolveSameDayPrequelTimeZone(this.effectiveSettings, consultation?.tenantId);
      const [prequel, earlierEncounters, testResults] = await Promise.all([
        resolveSameDayPrequel(
          { consultationRepository: this.consultationRepository, contextItemRepository: this.contextItemRepository },
          consultation,
          { timeZone },
        ),
        options.withEarlierEncounters
          ? resolveEarlierEncounters(this.contextItemRepository, consultation, {
              timeZone,
              // TASK-1078 (e2e r7 L2) — the interval runs start to start, like the final note's.
              ...(this.encounterRepository
                ? { encounterStartedAt: async (seq: number) => (await this.encounterRepository?.findBySeq(consultationId, seq))?.startedAt }
                : {}),
            })
          : Promise.resolve(''),
        clientClinicalContextReaderFor(this.contextItemRepository, this.secretsService).readTestResults(consultationId),
      ]);
      // The earlier visits today read in order: the chained same-day consultations, then this
      // consultation's own earlier encounters (TASK-1068 D-1).
      const summary = [prequel.summary, earlierEncounters].filter((part) => part.trim().length > 0).join('\n\n');
      const sameDayPrequel: SameDayPrequel = summary === prequel.summary ? prequel : { summary, hasSameDayPrequel: summary.trim().length > 0 };
      return { sameDayPrequel, testResults };
    } catch {
      return NO_CARRY_CONTEXT;
    }
  }

  /**
   * The client-supplied `vitals` / `previous_case_notes` for this session, resolved at most ONCE
   * and cached on it.
   *
   * Memoized through a promise rather than a boolean-plus-value, so two flushes racing the first
   * resolution share one read; the rows are written at `open` and cannot change for the life of
   * the consultation, which is what makes caching them correct rather than merely cheap. The
   * shared reader memoises too, but a NEW one is built per resolution here so the cache that
   * survives belongs to the SESSION and dies with it, rather than accumulating consultations on
   * this boot-time singleton.
   *
   * The read itself — filter by `kindKey`, newest wins, decrypt, parse, degrade to "the client
   * sent nothing" on any failure — is the shared module's, and so is what an absent value means.
   */
  private async resolveClientContext(session: LiveSession): Promise<LiveClientContext> {
    if (session.clientContext) return session.clientContext;
    if (!session.clientContextPromise) {
      session.clientContextPromise = clientClinicalContextReaderFor(this.contextItemRepository, this.secretsService)
        .read(session.consultationId)
        .then((resolved) => {
          session.clientContext = resolved;
          return resolved;
        });
    }
    return session.clientContextPromise;
  }

  /**
   * The consultation's department NAME, resolved once per session.
   *
   * Cached on the session rather than re-read per flush: the id was already frozen off the row
   * `ensureSubstrateResolved` reads, and a name that cannot change mid-consultation has no business
   * costing a query every twenty seconds.
   *
   * Never throws — mirrors `PromptAssemblyService.resolveDepartmentName`. A failed lookup yields
   * `null` and the builder's documented default; a note must still be produced.
   */
  private async resolveDepartmentName(session: LiveSession): Promise<string | null> {
    if (session.departmentName !== undefined) return session.departmentName;
    session.departmentName = await this.departmentNameOf(session.departmentId ?? null);
    return session.departmentName;
  }

  /**
   * One department id → its NAME, or `null`. Never throws.
   *
   * Extracted from {@link resolveDepartmentName} by TASK-946 OD-3 so the live handoff resolves
   * `current_department` through the same read — the alternative was a second copy of "look it
   * up, swallow the failure, fall back to the builder's default", which is exactly how the two
   * surfaces would come to disagree about a department that cannot be read.
   */
  private async departmentNameOf(departmentId: string | null): Promise<string | null> {
    if (!departmentId || !this.departmentRepository) return null;
    try {
      const department = await this.departmentRepository.findById(departmentId);
      return department?.name ?? null;
    } catch (error) {
      this.logger.warn({
        message: 'Department lookup failed — `current_department` falls back to its declared default',
        departmentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Publish the lane's degrade events on the session's CONTROL channel.
   *
   * The control channel rather than the live-summary channel on purpose: these
   * are statements about the ENGINE, not about the note, and folding them into
   * the note payload would make a consumer that ignores them look like a consumer
   * that saw a healthy flush.
   */
  private async publishDegradeEvents(session: LiveSession, run: RealtimeRunResult): Promise<void> {
    for (const event of run.events) {
      // PHI-safe: node identity, status and a reason CODE — never clinical text.
      this.logger.warn({ message: 'Realtime lane node degraded', consultationId: session.consultationId, ...event });
    }
    await this.safeChannelPublish(
      this.controlChannel(session.consultationId),
      JSON.stringify({ type: 'lane.degraded', consultationId: session.consultationId, events: run.events, at: new Date().toISOString() }),
    );
  }

  /**
   * Record the ordered trajectory for one flush:
   *   [LLM_CALL:flush, TOOL_CALL:nlp.classify-tokens (when NLP ran),
   *    GUARDRAIL:groundedness (when the gate ran), PHASE:publish].
   * sessionKind=LIVE_DOC, runId="" (non-Temporal sentinel), consultationId set,
   * seq monotonic within the session. Fire-and-forget: wrapped in try/catch so a
   * telemetry failure can never break the live flush the clinician depends on.
   */
  private async recordFlushTrajectory(
    session: LiveSession,
    ctx: {
      textStats: LiveSummaryStatsDto | null;
      textFailed: boolean;
      textLatencyMs: number;
      /** whether the bounded JSON auto-repair retry ran. */
      textRepaired: boolean;
      repairStats: LiveSummaryStatsDto | null;
      repairLatencyMs: number;
      nlpRan: boolean;
      nlpFailed: boolean;
      nlpLatencyMs: number;
      groundedness?: LiveSummaryGroundednessDto;
      groundednessLatencyMs: number;
    },
  ): Promise<void> {
    if (!this.trajectoryService) return;
    try {
      const now = Date.now();
      const common = {
        tenantId: session.tenantId,
        consultationId: session.consultationId,
        sessionKind: AgentSessionKind.LIVE_DOC,
        sessionId: session.trajectorySessionId,
        runId: '',
      } as const;

      const steps: CreateAgentTrajectoryStepInput[] = [];

      // 1) LLM_CALL — the TEXT running-summary generation for this flush.
      steps.push({
        ...common,
        seq: session.trajectorySeq++,
        stepType: AgentStepType.LLM_CALL,
        name: 'flush',
        status: ctx.textFailed ? AgentStepStatus.ERROR : AgentStepStatus.OK,
        startedAt: new Date(now - ctx.textLatencyMs),
        endedAt: new Date(now),
        durationMs: ctx.textLatencyMs,
        stats: (ctx.textStats ?? undefined) as CreateAgentTrajectoryStepInput['stats'],
        // WHICH agent/prompt version produced this flush (additive).
        ...(session.agentSnapshot
          ? {
              payloadRef: {
                agentId: session.agentSnapshot.agentId,
                promptTemplateId: session.agentSnapshot.promptTemplateId,
                promptVersionNumber: session.agentSnapshot.promptVersionNumber,
                resolvedFrom: session.agentSnapshot.resolvedFrom,
              },
            }
          : {}),
      });

      // 1b) LLM_CALL — the bounded JSON auto-repair retry,
      // recorded only when the corrective retry actually ran so the trajectory
      // reflects EXACTLY the TEXT calls this flush made (original + at most one repair).
      if (ctx.textRepaired) {
        steps.push({
          ...common,
          seq: session.trajectorySeq++,
          stepType: AgentStepType.LLM_CALL,
          name: 'flush.repair',
          status: AgentStepStatus.OK,
          startedAt: new Date(now - ctx.repairLatencyMs),
          endedAt: new Date(now),
          durationMs: ctx.repairLatencyMs,
          stats: (ctx.repairStats ?? undefined) as CreateAgentTrajectoryStepInput['stats'],
        });
      }

      // 2) TOOL_CALL — NLP token classification (only when it ran).
      if (ctx.nlpRan) {
        steps.push({
          ...common,
          seq: session.trajectorySeq++,
          stepType: AgentStepType.TOOL_CALL,
          name: 'nlp.classify-tokens',
          status: ctx.nlpFailed ? AgentStepStatus.ERROR : AgentStepStatus.OK,
          startedAt: new Date(now - ctx.nlpLatencyMs),
          endedAt: new Date(now),
          durationMs: ctx.nlpLatencyMs,
        });
      }

      // 3) GUARDRAIL — output groundedness gate (only when enabled/ran).
      if (ctx.groundedness) {
        steps.push({
          ...common,
          seq: session.trajectorySeq++,
          stepType: AgentStepType.GUARDRAIL,
          name: 'groundedness',
          status: AgentStepStatus.OK,
          startedAt: new Date(now - ctx.groundednessLatencyMs),
          endedAt: new Date(now),
          durationMs: ctx.groundednessLatencyMs,
          payloadRef: { verdict: ctx.groundedness.verdict },
        });
      }

      // 4) PHASE — publish to the live feed.
      steps.push({
        ...common,
        seq: session.trajectorySeq++,
        stepType: AgentStepType.PHASE,
        name: 'publish',
        status: AgentStepStatus.OK,
        startedAt: new Date(now),
        endedAt: new Date(now),
      });

      await this.trajectoryService.recordSteps(steps);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to record live-doc flush trajectory (non-fatal)',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A superseded generation finished late — count it and publish nothing (P0-A). */
  private dropStale(session: LiveSession): null {
    session.staleDropCount += 1;
    return null;
  }

  // ------------------------------------------------------------------
  // SSE relay
  // ------------------------------------------------------------------

  /**
   * SSE source for `GET /consultations/:id/live-summary/stream`. Subscribes to
   * the Redis channel FIRST (buffering through a ReplaySubject), then reads the
   * stored snapshot (late-join) and relays the buffered + live channel events —
   * de-duped against the snapshot by `updatedAt` — until the terminal
   * `closed: true`, with a periodic heartbeat so idle streams survive proxies.
   *
   * Two hazards this closes (both documented + solved identically in the sibling
   * `HarnessProgressService.subscribeToProgress`, ported here):
   *
   *   F-05 (snapshot-before-subscribe race): the old order read the snapshot
   *   and THEN subscribed, so any `safePublish` (including the terminal
   *   `closed`) that landed in the round-trip window was silently dropped for
   *   that viewer. Subscribe-first + buffer closes the window.
   *
   *   F-04 (shared-Subject teardown): the old finalize called
   *   `redisSubscriber.unsubscribeFromChannel(channel)` DIRECTLY, which
   *   unconditionally completes the SHARED per-channel Subject and starves every
   *   OTHER concurrent viewer of the same consultation (two tabs / a second
   *   clinician / a reconnect racing teardown). Teardown now relies EXCLUSIVELY
   *   on the refcounted finalize inside `subscribeToChannel` — releasing this
   *   viewer's bridge subscription decrements the refcount and only the LAST
   *   viewer out tears the Redis subscription down.
   *
   * TASK-932 wave 4 added two things on top, both additive:
   *
   *   L-1 — the late join replays TWO cached documents, note snapshot first and then the last
   *   warm-start `presummary`, because they live under different keys and a warm start
   *   published before this stream subscribed is otherwise lost (measured: degraded at +29 ms,
   *   subscribe at +56 ms).
   *
   *   L-2 — the SSE frame TYPE is tagged from each payload's own `event`, so a consumer
   *   discriminates in the transport (`addEventListener('section.patch', …)`) rather than by
   *   parsing every message. The payloads are byte-identical, and the two kinds a legacy
   *   consumer actually folds — the snapshot and `closed` — carry no `event` and therefore stay
   *   on the default `message` type.
   *
   * TASK-1001 S-9 added the SECTION plane to the late join — see {@link loadLiveSummaryLateJoin}.
   */
  subscribeToLiveSummary(consultationId: string): Observable<MessageEvent> {
    // S-9 — the tenant the late join reads persisted sections under, captured HERE: this runs
    // synchronously inside the request, the one moment the caller's tenant is certainly in scope,
    // while the read itself runs later inside the relay. The local session's tenant covers a
    // subscriber with no request context. Neither ⇒ no section replay, never a guessed tenant.
    const tenantId = this.cls?.get('tenantId') || this.sessions.get(consultationId)?.tenantId;
    const relay = sseFromRedisChannel(this.redisSubscriber, this.logger, {
      channel: this.channel(consultationId),
      // TASK-940 — the last RESOLVED heartbeat. This call site is synchronous and
      // holds no tenant, so it reads the snapshot the most recent flush refreshed;
      // the descriptor documents that granularity rather than claiming per-flush.
      heartbeatMs: this.realtimeBudgets.heartbeatMs,
      loadSnapshot: () => this.loadLiveSummaryLateJoin(consultationId, tenantId),
      isDuplicateOfSnapshot: (raw, _snapshot, emitted) => this.isDuplicateOfLiveSummarySnapshot(raw, emitted),
      // This channel is MULTIPLEXED, so the frame says which kind it carries: `section.patch` and
      // `presummary` become named SSE frames, and the undiscriminated whole-document snapshot and
      // its terminal `closed: true` stay on the default `message` type. The three harness relays
      // do not opt in, so they are untouched by construction.
      tagFrameTypeFromPayload: true,
      isTerminal: closedFlagTerminal,
      setupErrorPayload: JSON.stringify({ error: 'Failed to subscribe to live summary', consultationId }),
      logContext: { consultationId },
    });
    // TASK-1183 OD-9 — the citation policy, resolved once per subscription, applied to every relayed
    // frame (late join included). The Redis snapshot and the persisted note keep their labels.
    if (!this.citationPolicy || !tenantId) return relay;
    return withLiveCitationPolicy(
      relay,
      this.citationPolicy.resolve({ tenantId, consultationId }).then((policy) => policy.enabled),
    );
  }

  /**
   * Everything a late joiner is owed, in RENDER order: the whole-document note snapshot first,
   * then one `section.patch` per persisted section (TASK-1001 S-9), then the last warm-start
   * `presummary` event.
   *
   * The note and the pre-summary live under two keys because they are two documents (see
   * {@link preSummaryKey}), and the order is the contract — the note (whole, then per section) is
   * what the clinician is writing, the pre-summary is the background material beside it. Any of
   * them may be absent; absent entries are simply not emitted.
   *
   * ## S-9 — why the section plane is replayed, and why AFTER the snapshot
   *
   * A client folds `section.patch` by `(documentKey, sectionKey)` and applies one only when its
   * `revision` is newer. Replayed nothing but the snapshot — whose sections carried no key and no
   * revision — a reconnecting client could not seed that map: it applied whatever patch arrived
   * next, older or not, and held the snapshot's sections under a title-derived identity beside the
   * patches' template identity (the same section twice). Each section's CURRENT row is replayed as
   * the patch it would publish now, so a patch-plane client converges without waiting for the next
   * flush — and to the rows, which include a clinician's confirmed text that no patch ever carried
   * (an edit is written through REST, not this channel). After the snapshot, so a client that
   * replaces its sections on every snapshot still ends on the rows.
   *
   * The snapshot's own sections are stamped from the same rows — see {@link stampSnapshotSections}.
   *
   * ## A finished consultation — the terminal is LAST
   *
   * `…:last`'s final write is the `closed: true` payload. Every SDK stops reading there
   * (`@arcaai/vox-node` aborts on it, the browser SDK and the console disconnect), and the relay
   * completes on it (F5), so the terminal snapshot is moved BEHIND the section replay — a patch
   * after it would never be seen. That is also the order a live client saw at stop: the last
   * flush's patches, then `closed`.
   */
  private async loadLiveSummaryLateJoin(consultationId: string, tenantId?: string): Promise<string[]> {
    const encounter = await this.readLateJoinEncounter(consultationId);
    const [cachedSnapshot, cachedPreSummary, sections] = await Promise.all([
      this.cacheService.get(this.snapshotKey(consultationId)),
      this.cacheService.get(this.preSummaryKey(consultationId)),
      this.readLateJoinSections(consultationId, tenantId, encounter.seq),
    ]);
    const snapshot = this.writtenInEncounter(cachedSnapshot, encounter.startedAt) ? cachedSnapshot : null;
    const preSummary = this.writtenInEncounter(cachedPreSummary, encounter.startedAt) ? cachedPreSummary : null;
    const note = typeof snapshot === 'string' && snapshot !== '' ? this.stampSnapshotSections(snapshot, sections) : null;
    const replayed = sections.map((section) => JSON.stringify(section));
    const background = typeof preSummary === 'string' && preSummary !== '' ? [preSummary] : [];
    if (note === null) return [...replayed, ...background];
    return closedFlagTerminal(note) ? [...replayed, ...background, note] : [note, ...replayed, ...background];
  }

  /**
   * S-9 — every persisted section of the consultation, as the `section.patch` it would publish
   * NOW: its latest `revision`, its decrypted body, its current annotations (a `duplicate` flag
   * included) — built by the same `DocumentSectionStore.toPatch` the flush publishes through, so a
   * replayed patch and a live one cannot drift apart. `updatedAt` is the row's own (when that
   * revision was written); a replay is never an append, so `appended` is absent.
   *
   * Only ever ADDS frames. No repository, no encryptor, no tenant, or a failed read ⇒ `[]`, i.e.
   * exactly the late join that shipped before this. The encryptor is required rather than
   * optional: `content` has no column, so without it every body reads back empty — and an empty
   * body replayed at the row's revision would BLANK the section on the client and make it discard
   * the patch that restores it. For the same reason a section whose body cannot be decrypted is
   * left out rather than replayed empty. Never throws; logs counts, never content (PHI).
   */
  private async readLateJoinSections(
    consultationId: string,
    tenantId: string | undefined,
    encounterSeq: number | null = null,
  ): Promise<SectionPatchDto[]> {
    const repository = this.documentSectionRepository;
    const secrets = this.secretsService;
    if (!repository || !secrets || !tenantId) return [];
    try {
      const all = await repository.findByConsultation(tenantId, consultationId);
      // Rows outlive the append of a new encounter: replay only the current encounter's, or a
      // client joining encounter 2 is handed encounter 1's draft (and its lock) as this note.
      const rows = encounterSeq === null ? all : all.filter((row) => sectionEncounterSeq(row) === encounterSeq);
      const read = await Promise.all(
        rows.map(async (row): Promise<SectionPatchDto | null> => {
          try {
            const content = (await repository.decryptContentFromEntity(row, secrets)) ?? '';
            return { ...this.sections().toPatch(row, consultationId), content, updatedAt: row.updatedAt.toISOString() };
          } catch {
            return null;
          }
        }),
      );
      const patches = read.filter((patch): patch is SectionPatchDto => patch !== null);
      if (patches.length < rows.length) {
        this.logger.warn({
          message: 'Late-join section replay left out sections whose body could not be read',
          consultationId,
          skipped: rows.length - patches.length,
        });
      }
      return patches;
    } catch (error) {
      this.logger.warn({
        message: 'Late-join section replay unavailable — replaying the note snapshot only',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * The encounter a late joiner is owed: the consultation's current one, and when it started.
   * Either part may be unknown (`null`) — unwired or unreadable — and an unknown part filters
   * nothing, which is exactly the late join that shipped before encounters were scoped. Never throws.
   */
  private async readLateJoinEncounter(consultationId: string): Promise<{ seq: number | null; startedAt: Date | null }> {
    const seq = await this.readCurrentEncounterSeq(consultationId);
    if (seq === null || !this.encounterRepository) return { seq, startedAt: null };
    try {
      const startedAt = (await this.encounterRepository.findBySeq(consultationId, seq))?.startedAt;
      return { seq, startedAt: startedAt instanceof Date ? startedAt : null };
    } catch {
      return { seq, startedAt: null };
    }
  }

  /**
   * False only for a cached payload provably written BEFORE the current encounter started — an
   * earlier encounter's note or pre-summary (its terminal `closed: true` included, which would also
   * end the new encounter's stream before it produced anything). No start time, no `updatedAt`, or a
   * payload that cannot be read ⇒ true: never drop what cannot be shown to be stale.
   */
  private writtenInEncounter(raw: string | null | undefined, startedAt: Date | null): boolean {
    if (!startedAt || typeof raw !== 'string' || raw === '') return true;
    try {
      const updatedAt = (JSON.parse(raw) as { updatedAt?: unknown }).updatedAt;
      if (typeof updatedAt !== 'string') return true;
      const written = Date.parse(updatedAt);
      return Number.isNaN(written) || written >= startedAt.getTime();
    } catch {
      return true;
    }
  }

  /**
   * S-9 — give the replayed snapshot's sections the identity of their persisted rows.
   *
   * A snapshot section is tied to a row by render ordinal AND title (the flush builds
   * `sections[idx]` for the row it writes at `idx`, under the template's title); a section no row
   * matches, or more than one does (two documents sharing a heading at one ordinal), is left as it
   * was. A matched section gains `documentKey` + `sectionKey` — the key its patches carry — and
   * `revision` ONLY when its text is byte-identical to the row's. The snapshot is published BEFORE
   * the flush's section writes land, and a CONFIRMED section's snapshot text is the machine's
   * refused version, so the two can disagree; a revision stamped on text that is not that revision
   * would make a client discard the replayed patch carrying the real one.
   *
   * Nothing matched, or a snapshot it cannot read ⇒ the cached string is returned untouched, byte
   * for byte. Never throws: a throw here would reach the relay as a setup failure and cost the late
   * joiner the snapshot it was always owed.
   */
  private stampSnapshotSections(snapshot: string, sections: readonly SectionPatchDto[]): string {
    if (sections.length === 0) return snapshot;
    try {
      const payload = JSON.parse(snapshot) as LiveSummaryEventDto;
      if (!Array.isArray(payload.sections)) return snapshot;

      let stamped = false;
      const next = payload.sections.map((section, idx): LiveSummarySectionDto => {
        const rows = sections.filter((row) => row.idx === idx && row.title === section.title);
        const [row] = rows;
        if (rows.length !== 1 || !row) return section;
        stamped = true;
        return {
          ...section,
          documentKey: row.documentKey,
          sectionKey: row.sectionKey,
          ...(row.content === section.content ? { revision: row.revision } : {}),
        };
      });
      return stamped ? JSON.stringify({ ...payload, sections: next }) : snapshot;
    } catch {
      return snapshot;
    }
  }

  /** The `updatedAt` of a serialized live-summary payload; null when absent/corrupt. */
  private parseLiveSummaryUpdatedAt(snapshot: string | null | undefined): string | null {
    if (!snapshot) return null;
    try {
      const updatedAt = (JSON.parse(snapshot) as Partial<LiveSummaryEventDto>).updatedAt;
      return typeof updatedAt === 'string' ? updatedAt : null;
    } catch {
      return null;
    }
  }

  /**
   * The KIND of a serialized channel payload: its `event` discriminator, `''` for the
   * undiscriminated whole-document payload, `null` when it cannot be parsed at all.
   */
  private liveSummaryEventKind(raw: string | null | undefined): string | null {
    if (!raw) return null;
    try {
      const event = (JSON.parse(raw) as { event?: unknown }).event;
      return typeof event === 'string' ? event : '';
    } catch {
      return null;
    }
  }

  /**
   * True when a relayed channel event carries state an entry ALREADY EMITTED to this viewer
   * contained (same or older `updatedAt` — ISO strings compare lexicographically).
   *
   * Keyed on the event KIND, which is the whole point: three kinds share this channel (the
   * undiscriminated whole-document snapshot, `section.patch`, `presummary`) and their `updatedAt`
   * clocks are unrelated. Comparing a `presummary` against the NOTE snapshot's timestamp drops a
   * live warm-start event whenever the note happens to be as fresh — the warm-start panel going
   * dark again for exactly the reason L-1 exists to fix. Events with no `updatedAt`, and events
   * of a kind nothing was replayed for, are relayed untouched.
   *
   * The `presummary` kind uses BYTE IDENTITY instead of that timestamp comparison (L2 F-8). It is
   * not a document whose snapshot IS its state — it is a sequence of statuses (`running` →
   * `ready`/`degraded`) stamped from a MILLISECOND clock and cached before each publish, so a
   * successor separated only by a Redis round-trip routinely shares a millisecond with the event
   * a late joiner was replayed, and `<=` would swallow the terminal one: the panel spinning
   * forever on a warm start that already finished. The cached entry is a byte-identical copy of
   * what was published, which makes identity both the exact test for "this is the replay" and
   * the only one that cannot drop a newer event.
   *
   * The `section.patch` kind (TASK-1001 S-9) is keyed on the SECTION, not on the kind: a relayed
   * patch is a duplicate when the replay already delivered that `(documentKey, sectionKey)` at a
   * revision at least as new — which is exactly the patch a client would discard anyway, so
   * dropping it can never lose content, while a naive client is spared the repeat. Neither bytes
   * nor `updatedAt` would do: the replay rebuilds a patch from its row (a live one stamps the
   * publish time), and every section a flush writes shares that flush's clock. A patch missing
   * its `documentKey`, `sectionKey` or `revision` is relayed untouched.
   */
  private isDuplicateOfLiveSummarySnapshot(raw: string, emitted: readonly string[]): boolean {
    const kind = this.liveSummaryEventKind(raw);
    if (kind === null) return false;
    const replay = this.lateJoinReplayIndex(emitted);
    if (kind === 'section.patch') {
      const address = this.sectionPatchAddress(raw);
      const replayedRevision = address ? replay.sectionRevisions.get(address.key) : undefined;
      return address !== null && replayedRevision !== undefined && address.revision <= replayedRevision;
    }
    const sameKind = replay.firstOfKind.get(kind);
    if (sameKind === undefined) return false;
    if (kind === PRE_SUMMARY_EVENT) return raw === sameKind;
    const emittedUpdatedAt = this.parseLiveSummaryUpdatedAt(sameKind);
    if (!emittedUpdatedAt) return false;
    const updatedAt = this.parseLiveSummaryUpdatedAt(raw);
    return updatedAt != null && updatedAt <= emittedUpdatedAt;
  }

  /**
   * S-9 — what a late joiner's replay contained, indexed ONCE per subscription.
   *
   * The dedup runs for every relayed message for as long as the stream is open, and the replay
   * now carries a patch per section beside the whole note, so re-parsing it per message would
   * parse the entire note a dozen times over on every flush. The relay hands the predicate the
   * same `emitted` array for its whole lifetime, which is what the WeakMap keys on.
   */
  private readonly lateJoinReplayIndexes = new WeakMap<
    readonly string[],
    { firstOfKind: ReadonlyMap<string, string>; sectionRevisions: ReadonlyMap<string, number> }
  >();

  private lateJoinReplayIndex(emitted: readonly string[]) {
    const known = this.lateJoinReplayIndexes.get(emitted);
    if (known) return known;
    const firstOfKind = new Map<string, string>();
    const sectionRevisions = new Map<string, number>();
    for (const entry of emitted) {
      const kind = this.liveSummaryEventKind(entry);
      if (kind === null) continue;
      if (!firstOfKind.has(kind)) firstOfKind.set(kind, entry);
      const address = kind === 'section.patch' ? this.sectionPatchAddress(entry) : null;
      if (address) sectionRevisions.set(address.key, Math.max(address.revision, sectionRevisions.get(address.key) ?? address.revision));
    }
    const index = { firstOfKind, sectionRevisions };
    this.lateJoinReplayIndexes.set(emitted, index);
    return index;
  }

  /** `documentKey::sectionKey` + `revision` of a serialized `section.patch`; null unless it carries all three. */
  private sectionPatchAddress(raw: string): { key: string; revision: number } | null {
    try {
      const patch = JSON.parse(raw) as Partial<SectionPatchDto>;
      if (typeof patch.documentKey !== 'string' || typeof patch.sectionKey !== 'string' || typeof patch.revision !== 'number') return null;
      return { key: `${patch.documentKey}::${patch.sectionKey}`, revision: patch.revision };
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // Private helpers
  // ------------------------------------------------------------------

  /**
   * The per-utterance metadata for `transcriptParts[from, to)`, with offsets into the string that
   * range JOINS to — which is what the capture node publishes, not the session transcript.
   *
   * The cursor walks EVERY part in the range while only TIMED parts are emitted, so the offsets
   * stay true to the joined text even when some utterance carried no timing. That case is a manual
   * `ingestSegment` (or a test); the STT bridge types `startTime`/`endTime` as required numbers, so
   * a live capture times every utterance. An untimed part contributes its words to `transcript`
   * and no entry here — deliberately, because the alternative is a segment claiming `start: 0`,
   * and a fabricated measurement is worse than a missing one.
   *
   * The join rule is `parts.join(' ')` with parts already trimmed and non-empty at ingest, so
   * `transcript.slice(charStart, charEnd) === segment.text` holds by construction rather than by
   * a text search that a repeated phrase could fool.
   */
  private buildGraphSegments(session: LiveSession, from: number, to: number, skip?: ReadonlySet<number>): RealtimeTranscriptSegment[] {
    const built: RealtimeTranscriptSegment[] = [];
    let cursor = 0;
    // TASK-1059 C-0 — parts the context judge excluded are not in the published string at all.
    let joined = false;
    for (let i = from; i < to; i++) {
      const part = session.transcriptParts[i];
      if (part === undefined) continue;
      if (skip?.has(i)) continue;
      if (joined) cursor += 1; // the single space `join(' ')` puts before this part
      joined = true;
      const charStart = cursor;
      cursor += part.length;

      const meta = session.transcriptSegments[i];
      if (meta?.startTime === undefined || meta.endTime === undefined) continue;

      built.push({
        text: part,
        start: meta.startTime,
        end: meta.endTime,
        charStart,
        charEnd: cursor,
        // Only finals reach `transcriptParts` (`ingestSegment` returns early on a partial), so
        // this is a statement of that invariant rather than a passthrough of the frame's flag.
        isFinal: true,
        ...(meta.speaker === undefined ? {} : { speaker: meta.speaker }),
        ...(meta.speakerConfidence === undefined ? {} : { speakerConfidence: meta.speakerConfidence }),
        ...(meta.utteranceIndex === undefined ? {} : { utteranceIndex: meta.utteranceIndex }),
        ...(meta.seq === undefined ? {} : { seq: meta.seq }),
        ...(meta.resultType === undefined ? {} : { resultType: meta.resultType }),
        ...(meta.stableChars === undefined ? {} : { stableChars: meta.stableChars }),
        ...(meta.language === undefined ? {} : { language: meta.language }),
        ...(meta.inferenceMs === undefined ? {} : { inferenceMs: meta.inferenceMs }),
        ...(meta.receivedAtMs === undefined ? {} : { receivedAtMs: meta.receivedAtMs }),
        ...(meta.words === undefined ? {} : { words: meta.words }),
        // A5 — mic identity travels with the utterance it labels, so the capture node's published
        // segments (and through them the live handoff the durable finalizer binds) can attribute a
        // turn to a microphone.
        ...(meta.metadata === undefined ? {} : { metadata: meta.metadata }),
      });
    }
    return built;
  }

  /**
   * Supersede: one live STT session per consultation, last writer wins. The
   * re-bind above is the moment the old binding is replaced, and it is synchronous, so two racing
   * starts on this instance each announce exactly the session they replaced. The listener
   * finalizes it through the normal teardown (flush, then upload), so its recording is stored;
   * nothing here cancels it. Instances without this session fall back to the durable binding
   * (`ConsultationService.startRecording`).
   */
  private announceSupersededSttSession(session: LiveSession, supersededSessionId: string, supersedingSessionId: string): void {
    const event: SttSessionSupersededEvent = {
      tenantId: session.tenantId,
      consultationId: session.consultationId,
      supersededSessionId,
      supersedingSessionId,
    };
    this.logger.log({ message: 'STT session superseded by a newer recording/start (live binding)', ...event });
    try {
      this.eventEmitter?.emit(STT_SESSION_SUPERSEDED_EVENT, event);
    } catch (error) {
      // A synchronous listener failure must never fail the recording start it rode on.
      this.logger.warn({
        message: 'STT session superseded event could not be delivered — the old session ends by its own idle reaper',
        ...event,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private attachSttStream(session: LiveSession, sessionId: string): void {
    session.sttSubscription?.unsubscribe();
    session.sessionId = sessionId;
    if (!this.audioBridge) return;

    // The zero of the STT segment clock, as observed here. Stamped BEFORE the subscription so it
    // cannot be later than the first segment it has to anchor.
    session.sttStreamEpochMs = Date.now();
    // TASK-1100 — the text a declared role is shown as; resolved off the hot path, default meanwhile.
    void this.loadSpeakerRoleLabels(session);

    try {
      session.sttSubscription = this.audioBridge.subscribeToResults(sessionId).subscribe({
        next: (msg) => {
          // The result stream now also carries non-transcript status frames
          // (provider_switched); narrow to transcripts before reading
          // transcript-only fields.
          if (msg?.type === 'transcript' && msg.isFinal && msg.text?.trim()) {
            this.ingestSegment(session.consultationId, this.segmentFromResult(session, sessionId, msg));
          }
        },
        error: (error) => {
          this.logger.warn({
            message: 'STT result stream error',
            consultationId: session.consultationId,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      });
    } catch (error) {
      this.logger.warn({
        message: 'Failed to attach STT result stream — falling back to manual ingest',
        consultationId: session.consultationId,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * One STT final as the segment this service ingests (TASK-1100 L7b: shared by the single stream
   * and every capture-group tap). `memberRole` is a group member's declared role; it stands where the
   * frame's own `speakerRole` would (`undefined` on the single stream, which is therefore unchanged).
   */
  private segmentFromResult(
    session: LiveSession,
    sessionId: string,
    msg: StreamingTranscriptMessage,
    memberRole?: SpeakerRole,
  ): LiveTranscriptSegment {
    // TASK-1100 AC-5 (reverses A5's "measurement wins") — a DECLARATION wins over the
    // diarizer: declared role (frame `speakerRole` or `metadata.speaker_role`, shown as the
    // tenant display label) → declared `metadata.speaker_label` → the bridge's diarizer
    // label → the raw diarizer id. Not gated by a capture group (PB-3).
    const attributed = resolveSpeakerAttribution({
      metadata: msg.metadata,
      sessionRole: msg.speakerRole ?? memberRole,
      diarizerLabel: msg.speakerLabel,
      displayLabels: session.speakerRoleLabels,
    });
    // Forward the CORRELATION, not just the words. Every field below is already on the
    // frame (`SttTranscriptResult`); reading only `msg.text` here is what used to strand
    // the timing at the socket, so the transcript the graph lane published could not be
    // reconciled with the audio that produced it.
    return {
      text: msg.text,
      isFinal: true,
      // The utterance ordinal IS the segment's identity on this stream, so use it as the
      // id rather than the `seg-N` counter `ingestSegment` falls back to — that counter is
      // this service's arrival order, which diverges from the producer's the moment a
      // frame is dropped or replayed.
      segmentId: msg.utteranceIndex !== undefined ? `utt-${msg.utteranceIndex}` : undefined,
      startTime: msg.startTime,
      endTime: msg.endTime,
      utteranceIndex: msg.utteranceIndex,
      // `speakerLabel` is the anonymous human-readable name the bridge derives once from
      // `speakerId`; `speakerId` is the raw diarization cluster. Prefer the label and fall
      // back to the id — carrying both would leave a consumer to guess which identifies.
      // TASK-1100 AC-5 — both come AFTER the client's declaration (see `attributed`).
      speaker: attributed.speakerLabel ?? msg.speakerId,
      ...(attributed.speakerRole ? { speakerRole: attributed.speakerRole } : {}),
      // TASK-1092 wave-6 lane B — the timeline its times are measured against (see `resolveDeclaredSpeakers`).
      sttSessionId: sessionId,
      // A5 — the declaration itself, carried whole and uninterpreted. `speaker` above is
      // one reading of it; a consumer that wants the mic id (or anything else the tenant
      // declared) needs the object, not this service's opinion of it.
      metadata: msg.metadata,
      speakerConfidence: msg.speakerConfidence,
      // `detectedLanguage`, not the session's configured mode: this field exists to say
      // what was actually SPOKEN in this utterance, which is the whole point of it on a
      // code-switched capture. Absent for engines that do not detect.
      language: msg.detectedLanguage,
      resultType: msg.resultType,
      stableChars: msg.stableChars,
      // `{ word, start, end, confidence }` on the wire; `text` here, matching the segment
      // schema. A null confidence (Whisper reports none) is dropped rather than coerced
      // to 0, which a consumer would read as "certainly wrong".
      words: msg.wordTimestamps?.map((w) => ({
        text: w.word,
        start: w.start,
        end: w.end,
        ...(w.confidence === null ? {} : { confidence: w.confidence }),
      })),
      receivedAtMs: Date.now(),
      // `seq` and `inferenceMs` are deliberately ABSENT, not forgotten: the bridge's
      // Redis projection (`projectAndEmitResult`) does not carry `inference_ms`, and the
      // monotonic transcript `seq` is assigned further downstream, by the WS gateway as it
      // forwards to a socket client. Neither is knowable here, and inventing one would put
      // a number in a field whose only purpose is to be trusted.
    };
  }

  // ------------------------------------------------------------------
  // TASK-1100 L7b — capture groups: one STT tap per member session
  // ------------------------------------------------------------------

  /**
   * Bind `session` to `group`, keeping everything the session accumulated (a sibling joining or
   * leaving is not a new session — `sections().forget` is never called here).
   *
   * - kept: a named member that is already attached (never re-subscribed);
   * - attached: a named member that is not, with its OWN epoch;
   * - superseded (detached, and announced when `announce`): the single stream when it is not a named
   *   member, every member of a DIFFERENT group, and an attached member on the SAME mic as a newly
   *   named one (the newer session replaces it);
   * - never superseded: a sibling of the same group on another mic, named or not (AC-3).
   */
  private bindCaptureGroup(session: LiveSession, group: LiveCaptureGroup, opts: { announce: boolean }): void {
    const named = new Set(group.members.map((member) => member.sessionId));
    const superseded: Array<{ sessionId: string; by: string }> = [];
    const first = group.members[0]!.sessionId;
    // A single stream that becomes a member keeps its epoch, so its replayed and new finals share one clock.
    let carriedEpoch: { sessionId: string; epochMs: number } | undefined;

    if (session.captureGroup && session.captureGroup.captureGroupId !== group.captureGroupId) {
      const previous = [...session.captureGroup.taps.keys()];
      this.unbindCaptureGroup(session, { release: true });
      for (const sessionId of previous) if (!named.has(sessionId)) superseded.push({ sessionId, by: first });
      // Repointed below, to the new group's first member.
      session.sessionId = undefined;
    }
    if (!session.captureGroup) {
      // The single stream this session read until now: a named member is re-read as a tap (a
      // replayed final is folded once by `ingestedFinalKeys`); anything else is superseded.
      session.sttSubscription?.unsubscribe();
      session.sttSubscription = undefined;
      if (session.sessionId && !named.has(session.sessionId)) superseded.push({ sessionId: session.sessionId, by: first });
      else if (session.sessionId && session.sttStreamEpochMs !== undefined) {
        carriedEpoch = { sessionId: session.sessionId, epochMs: session.sttStreamEpochMs };
      }
      session.captureGroup = {
        captureGroupId: group.captureGroupId,
        taps: new Map(),
        held: [],
        released: [],
        arrivals: 0,
        dedup: resolveCrossMicDedupPolicy(undefined),
      };
      // The tenant's dedup policy and role labels, off the hot path; the descriptor defaults meanwhile.
      void this.loadCrossMicDedupPolicy(session, session.captureGroup);
      void this.loadSpeakerRoleLabels(session);
    }
    const state = session.captureGroup;

    for (const member of group.members) {
      if (state.taps.has(member.sessionId)) continue;
      if (member.micId) {
        for (const tap of [...state.taps.values()]) {
          if (tap.micId !== member.micId || named.has(tap.sessionId)) continue;
          this.removeCaptureTap(session, state, tap, { release: false });
          superseded.push({ sessionId: tap.sessionId, by: member.sessionId });
        }
      }
      const tap = this.attachCaptureTap(session, state, member, carriedEpoch?.sessionId === member.sessionId ? carriedEpoch.epochMs : undefined);
      if (!group.captureGroupId.startsWith(PENDING_CAPTURE_GROUP_PREFIX)) tap.captureGroupId = group.captureGroupId;
      // A member named by id only (`sessionIds`): its mic, role and group come from its binding.
      if (!tap.micId) void this.loadCaptureMemberMeta(session, state, tap, { named, announce: opts.announce });
    }

    // The readers that know one stream only (graph audio, owner record) follow the group's first member.
    if (!session.sessionId || !state.taps.has(session.sessionId)) {
      const primary = state.taps.get(first) ?? state.taps.values().next().value;
      if (primary) {
        session.sessionId = primary.sessionId;
        session.sttStreamEpochMs = primary.epochMs;
      }
    }
    if (opts.announce) for (const { sessionId, by } of superseded) this.announceSupersededSttSession(session, sessionId, by);
    this.releaseCaptureSegments(session, false);
  }

  /**
   * Stop streaming the session's capture group: every tap unsubscribed (never the STT sessions
   * themselves — see {@link teardownLocal}), the held finals appended first when `release`, dropped
   * otherwise (a torn-down session). Announces each member superseded by `supersedingSessionId`.
   */
  private unbindCaptureGroup(session: LiveSession, opts: { release: boolean; supersedingSessionId?: string; announce?: boolean }): void {
    const state = session.captureGroup;
    if (!state) return;
    if (opts.release) this.releaseCaptureSegments(session, true);
    if (state.releaseTimer) clearTimeout(state.releaseTimer);
    state.releaseTimer = undefined;
    state.held = [];
    session.captureGroup = undefined;
    const taps = [...state.taps.values()];
    state.taps.clear();
    for (const tap of taps) {
      tap.subscription?.unsubscribe();
      if (opts.announce && opts.supersedingSessionId && tap.sessionId !== opts.supersedingSessionId) {
        this.announceSupersededSttSession(session, tap.sessionId, opts.supersedingSessionId);
      }
    }
  }

  /**
   * TASK-1100 L7b — detach ONE member of the consultation's capture group (its stream ended, or the
   * lifecycle stopped it). The other members keep feeding, and what this member's open utterance was
   * holding back is released. No supersede announcement. `false` when it is not an attached member.
   */
  detachCaptureMember(consultationId: string, sessionId: string): boolean {
    const session = this.sessions.get(consultationId);
    const state = session?.captureGroup;
    const tap = state?.taps.get(sessionId);
    if (!session || !state || !tap) return false;
    return this.removeCaptureTap(session, state, tap, { release: true });
  }

  private attachCaptureTap(session: LiveSession, state: LiveCaptureGroupState, member: LiveCaptureMember, epochMs?: number): StreamTap {
    // Stamped BEFORE the subscription, like the single stream's epoch, so it cannot be later than
    // the first segment it anchors.
    const tap: StreamTap = {
      sessionId: member.sessionId,
      ...(member.micId ? { micId: member.micId } : {}),
      ...(member.speakerRole ? { speakerRole: member.speakerRole } : {}),
      epochMs: epochMs ?? Date.now(),
    };
    state.taps.set(tap.sessionId, tap);
    if (!this.audioBridge) return tap;
    try {
      const subscription = this.audioBridge.subscribeToResults(tap.sessionId, { sessionEcho: this.captureTapEcho(state, tap) }).subscribe({
        next: (msg) => {
          if (msg?.type === 'transcript') this.onCaptureResult(session, state, tap, msg);
        },
        // A member dropping must never stop the others: only its own tap goes.
        error: (error) => {
          this.logger.warn({
            message: 'STT result stream of a capture-group member failed — the other members keep feeding',
            consultationId: session.consultationId,
            sessionId: tap.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          this.removeCaptureTap(session, state, tap, { release: true });
        },
        complete: () => {
          this.removeCaptureTap(session, state, tap, { release: true });
        },
      });
      // A stream that ended synchronously has already removed its tap; do not resurrect it.
      if (state.taps.get(tap.sessionId) === tap) {
        tap.subscription = subscription;
        this.refreshCaptureTapClock(session, state, tap);
      } else subscription.unsubscribe();
    } catch (error) {
      this.logger.warn({
        message: 'Failed to attach the STT result stream of a capture-group member — the other members keep feeding',
        consultationId: session.consultationId,
        sessionId: tap.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      state.taps.delete(tap.sessionId);
    }
    return tap;
  }

  /**
   * TASK-1100 lane C — the session echo a member's bridge subscription carries, so its finals arrive
   * stamped with the wall window of the CLIENT capture clock, exactly as the gateway stamps captions
   * and the transcript record stamps ingest (`wallWindowOf` over the session's clock marks). Every
   * member is read LIVE, per frame: the identity through getters (a member named by id only learns
   * its mic from its binding after attach), the window from {@link StreamTap.clockMarks} as last read.
   * No `speakerRole` and no display labels: this service attributes each final itself
   * ({@link segmentFromResult}, with the tenant labels it resolves after attach).
   */
  private captureTapEcho(state: LiveCaptureGroupState, tap: StreamTap): StreamSessionEcho {
    return {
      get captureGroupId() {
        return tap.captureGroupId ?? state.captureGroupId;
      },
      get micId() {
        return tap.micId;
      },
      wallClock: (startTime: number, endTime: number) => (tap.clockMarks ? wallWindowOf(tap.clockMarks, startTime, endTime) : undefined),
    };
  }

  /**
   * TASK-1100 lane C — re-read a member's clock marks from `stream-session-marks:<id>` (the record the
   * gateway rewrites on every mark). Single-flight per tap: a call while a read is in flight asks for
   * exactly one more read after it. Never throws; a missing record keeps the marks last read.
   */
  private refreshCaptureTapClock(session: LiveSession, state: LiveCaptureGroupState, tap: StreamTap): void {
    if (!this.cacheService) return;
    if (tap.marksReading) {
      tap.marksReadAgain = true;
      return;
    }
    tap.marksReading = true;
    void (async () => {
      try {
        do {
          tap.marksReadAgain = false;
          const raw = await this.cacheService.get(`${STREAM_SESSION_MARKS_KEY_PREFIX}${tap.sessionId}`);
          if (typeof raw === 'string' && raw.length > 0) {
            const marks = parseMetadataMarks(JSON.parse(raw));
            tap.clockMarks = marks.clock ?? [];
          }
          tap.marksReadFailed = false;
        } while (tap.marksReadAgain && state.taps.get(tap.sessionId) === tap);
      } catch (error) {
        if (!tap.marksReadFailed) {
          this.logger.warn({
            message: 'Capture-group member clock marks could not be read — its turns order by the tap epoch until a read succeeds',
            consultationId: session.consultationId,
            sessionId: tap.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        tap.marksReadFailed = true;
      } finally {
        tap.marksReading = false;
      }
    })();
  }

  /**
   * TASK-1100 L7b — a member named by id only: read its capture declaration (`captureGroupId`,
   * `micId`, `speakerRole`) from the binding meta record the gateway wrote at session create, then
   * reconcile the group — the real group id replaces a pending one, and an attached member the start
   * did not name is superseded when it is on the same mic or in another group. Never a sibling.
   * Never throws: a missing or unreadable record leaves the member untagged.
   */
  private async loadCaptureMemberMeta(
    session: LiveSession,
    state: LiveCaptureGroupState,
    tap: StreamTap,
    opts: { named: ReadonlySet<string>; announce: boolean },
  ): Promise<void> {
    let meta: Record<string, unknown> | undefined;
    try {
      const raw = await this.cacheService.get(`${STREAM_SESSION_META_KEY_PREFIX}${tap.sessionId}`);
      const parsed: unknown = typeof raw === 'string' && raw.length > 0 ? JSON.parse(raw) : undefined;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
    } catch (error) {
      this.logger.warn({
        message: 'Capture-group member binding could not be read — its turns carry no mic or role',
        consultationId: session.consultationId,
        sessionId: tap.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!meta || session.captureGroup !== state || state.taps.get(tap.sessionId) !== tap) return;
    if (typeof meta.micId === 'string' && meta.micId.length > 0) tap.micId ??= meta.micId;
    if (isSpeakerRole(meta.speakerRole)) tap.speakerRole ??= meta.speakerRole;
    if (typeof meta.captureGroupId === 'string' && meta.captureGroupId.length > 0) {
      tap.captureGroupId = meta.captureGroupId;
      if (state.captureGroupId.startsWith(PENDING_CAPTURE_GROUP_PREFIX)) state.captureGroupId = meta.captureGroupId;
    }
    for (const other of [...state.taps.values()]) {
      if (other === tap || opts.named.has(other.sessionId)) continue;
      const sameMic = !!tap.micId && other.micId === tap.micId;
      const otherGroup = !!tap.captureGroupId && !!other.captureGroupId && other.captureGroupId !== tap.captureGroupId;
      if (!sameMic && !otherGroup) continue;
      this.removeCaptureTap(session, state, other, { release: true });
      if (opts.announce) this.announceSupersededSttSession(session, other.sessionId, tap.sessionId);
    }
    if (tap.captureGroupId && state.captureGroupId !== tap.captureGroupId && opts.named.has(tap.sessionId)) state.captureGroupId = tap.captureGroupId;
  }

  /** Remove `tap` from `state` (its subscription with it); `false` when it was no longer there. */
  private removeCaptureTap(session: LiveSession, state: LiveCaptureGroupState, tap: StreamTap, opts: { release: boolean }): boolean {
    if (state.taps.get(tap.sessionId) !== tap) return false;
    state.taps.delete(tap.sessionId);
    tap.subscription?.unsubscribe();
    if (session.sessionId === tap.sessionId) {
      const next = state.taps.values().next().value;
      if (next) {
        session.sessionId = next.sessionId;
        session.sttStreamEpochMs = next.epochMs;
      }
    }
    if (opts.release && session.captureGroup === state) this.releaseCaptureSegments(session, false);
    return true;
  }

  /** One frame of a member's stream: a partial opens the mic's utterance; a final closes and holds it. */
  private onCaptureResult(session: LiveSession, state: LiveCaptureGroupState, tap: StreamTap, msg: StreamingTranscriptMessage): void {
    if (session.captureGroup !== state || state.taps.get(tap.sessionId) !== tap) return;
    // Marks the gateway placed since the last read anchor this member's NEXT frames.
    this.refreshCaptureTapClock(session, state, tap);
    const { wallStartMs, wallEndMs } = this.captureWallBounds(tap, msg);
    if (!msg.isFinal) {
      if (msg.text?.trim() && tap.openSinceWallMs === undefined) tap.openSinceWallMs = wallStartMs;
      return;
    }
    tap.openSinceWallMs = undefined;
    if (msg.text?.trim()) {
      const micId = msg.micId ?? tap.micId;
      this.holdCaptureSegment(state, {
        ...this.segmentFromResult(session, tap.sessionId, msg, tap.speakerRole),
        captureGroupId: state.captureGroupId,
        ...(micId ? { micId } : {}),
        wallStartMs,
        wallEndMs,
        ...(typeof msg.levelDbfs === 'number' && Number.isFinite(msg.levelDbfs) ? { levelDbfs: msg.levelDbfs } : {}),
      });
    }
    this.releaseCaptureSegments(session, false);
  }

  /**
   * A member segment's wall-clock bounds: the gateway's (`wallStartMs`/`wallEndMs`, from the
   * session's clock marks) when the frame carries them, else this member tap's own epoch plus the
   * segment offset — the same anchor the single stream's `sttStreamEpochMs` is.
   */
  private captureWallBounds(tap: StreamTap, msg: StreamingTranscriptMessage): { wallStartMs: number; wallEndMs: number } {
    const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
    const offset = (seconds: unknown): number | undefined => {
      const value = finite(seconds);
      return value === undefined ? undefined : tap.epochMs + value * 1000;
    };
    const wallStartMs = finite(msg.wallStartMs) ?? offset(msg.startTime) ?? Date.now();
    const wallEndMs = finite(msg.wallEndMs) ?? offset(msg.endTime) ?? wallStartMs;
    return { wallStartMs, wallEndMs: Math.max(wallStartMs, wallEndMs) };
  }

  /**
   * Hold a member's final until it can be appended in order — unless the merge rule (AC-8,
   * {@link mergeMicTimeline}, the tenant's `consultation.transcript.crossMicDedup`) judges it the
   * quieter copy of a held or appended twin (dropped), or the louder copy of a held twin (it takes the
   * twin's place). A twin already in the transcript stays: the note is append-only.
   */
  private holdCaptureSegment(state: LiveCaptureGroupState, segment: LiveTranscriptSegment): void {
    const incoming = { segment, heldAtMs: Date.now(), arrival: state.arrivals++ };
    const id = String(incoming.arrival);
    const releasedIds = new Set(state.released.map((released) => String(released.arrival)));
    const { duplicateOf } = mergeMicTimeline(
      [...state.released, ...state.held, incoming].map((entry) => liveMicEntry(entry.segment, entry.arrival)),
      state.dedup,
    );
    if (duplicateOf.has(id)) return;
    const beaten = new Set([...duplicateOf].filter(([, keptId]) => keptId === id).map(([suppressedId]) => suppressedId));
    if ([...beaten].some((suppressedId) => releasedIds.has(suppressedId))) return;
    if (beaten.size > 0) state.held = state.held.filter((held) => !beaten.has(String(held.arrival)));
    state.held.push(incoming);
  }

  /**
   * Append the held finals that are ready, earliest wall clock first. The earliest one is ready when
   * no OTHER member has an open utterance that began before it ended (that member may still finalize
   * something earlier, or the same words), when it has waited one live-flush idle interval
   * (`liveFlush.idleMs`, the safety valve for a partial that never finalizes), or when `force`
   * (stop). Members' finals therefore enter `transcriptParts` — append-only — in wall-clock order.
   */
  private releaseCaptureSegments(session: LiveSession, force: boolean): void {
    const state = session.captureGroup;
    if (!state) return;
    if (state.releaseTimer) clearTimeout(state.releaseTimer);
    state.releaseTimer = undefined;
    // The order of the merge rule (wall clock, then arrival), with de-duplication already applied at hold.
    const byArrival = new Map(state.held.map((held) => [held.arrival, held]));
    state.held = mergeMicTimeline(
      state.held.map((held) => liveMicEntry(held.segment, held.arrival)),
      { ...state.dedup, enabled: false },
    ).ordered.map((entry) => byArrival.get(entry.arrival)!);
    const holdMs = this.lastAgenticContext.idleMs;
    const now = Date.now();
    while (state.held.length > 0) {
      const next = state.held[0]!;
      if (!force && now - next.heldAtMs < holdMs && this.captureSegmentBlocked(state, next.segment)) break;
      state.held.shift();
      state.released.push({ segment: next.segment, arrival: next.arrival });
      if (state.released.length > CAPTURE_GROUP_RELEASED_MEMORY) state.released.shift();
      this.ingestSegment(session.consultationId, next.segment);
    }
    if (state.held.length > 0 && !session.stopping) {
      const waitMs = Math.max(1, state.held[0]!.heldAtMs + holdMs - now);
      state.releaseTimer = setTimeout(() => {
        state.releaseTimer = undefined;
        if (session.captureGroup === state) this.releaseCaptureSegments(session, false);
      }, waitMs);
    }
  }

  private captureSegmentBlocked(state: LiveCaptureGroupState, segment: LiveTranscriptSegment): boolean {
    const endMs = segment.wallEndMs ?? segment.wallStartMs ?? 0;
    for (const tap of state.taps.values()) {
      if (tap.sessionId !== segment.sttSessionId && tap.openSinceWallMs !== undefined && tap.openSinceWallMs < endMs) return true;
    }
    return false;
  }

  /** `consultation.transcript.crossMicDedup` (open-to-default) onto the group. Never throws. */
  private async loadCrossMicDedupPolicy(session: LiveSession, state: LiveCaptureGroupState): Promise<void> {
    if (!this.effectiveSettings || !session.tenantId) return;
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY, { tenantId: session.tenantId });
      state.dedup = resolveCrossMicDedupPolicy(resolved.value);
    } catch (error) {
      this.logger.warn({
        message: 'consultation.transcript.crossMicDedup could not be resolved — the default de-duplication policy applies',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private scheduleFlush(session: LiveSession): void {
    if (session.timer) return; // a flush is already pending
    if (session.stopping) return; // TASK-1022 (D-FLUSH) / TASK-1063 1a — no flush after stop
    session.timer = setTimeout(() => {
      session.timer = undefined;
      void this.flush(session.consultationId);
    }, this.lastAgenticContext.idleMs);
  }

  /**
   * Schedule the single trailing re-run for a throttled flush (P0-A). Coalesces a
   * burst into one flush fired exactly when the min-interval window reopens.
   */
  private scheduleThrottledFlush(session: LiveSession, floorMs = 0): void {
    if (session.throttleTimer) return; // already pending
    if (session.stopping) return; // TASK-1022 (D-FLUSH) / TASK-1063 1a — no flush after stop
    const delay = Math.max(floorMs, this.lastAgenticContext.minIntervalMs - (Date.now() - session.lastFlushAt));
    session.throttleTimer = setTimeout(() => {
      session.throttleTimer = undefined;
      void this.flush(session.consultationId);
    }, delay);
  }

  private clearTimer(session: LiveSession): void {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = undefined;
    }
  }

  /**
   * Acquire the single-owner lock and subscribe to the cross-instance control
   * channel.
   *
   * The acquire is now an atomic compare-and-set (`LOCK_ACQUIRE_SCRIPT`): when a
   * live foreign instance already owns the consultation we BAIL OUT of the watcher
   * instead of overwriting its lock — that stops the duplicate TEXT spend and the
   * duplicate PRE_SUMMARY row. On success we keep the lock fresh with a fenced
   * periodic renewal for the life of the session. Fail-open on a Redis error /
   * outage so a cache blip never kills live documentation in the common
   * single-instance deployment; the durable-snapshot repo dedup is the backstop
   * if two instances ever do run at once.
   */
  private async claimOwnership(session: LiveSession): Promise<void> {
    // `IRedisCacheService.eval` returns `null` (it never throws) when Redis is
    // unavailable, so a cache outage yields `denied === false` — fail open, live
    // docs keep working. Only an explicit `0` (a live foreign owner) stands us down.
    const result = await this.cacheService.eval(LOCK_ACQUIRE_SCRIPT, 1, this.lockKey(session.consultationId), this.instanceId, String(this.LOCK_TTL));
    const denied = result === 0 || result === '0';

    if (denied) {
      // Out of the session map while ownership is decided: this instance must neither flush (a
      // duplicate TEXT call beside the owner's) nor report the session active. Back in only if it
      // takes ownership and no newer session for the consultation started here meanwhile.
      if (this.sessions.get(session.consultationId) === session) this.sessions.delete(session.consultationId);
      const outcome = await this.resolveForeignOwnership(session);
      const taken = outcome === 'taken-over' && !this.sessions.has(session.consultationId);
      if (taken) this.sessions.set(session.consultationId, session);
      if (!taken) {
        this.logger.warn({
          message:
            outcome === 'forwarded'
              ? 'Live-doc owner lock held by a live instance — the start was forwarded to it; no duplicate watcher here'
              : 'Live-doc owner lock held by another instance — skipping duplicate watcher',
          consultationId: session.consultationId,
        });
        this.teardownLocal(session); // fenced release is a no-op here (foreign lock left intact)
        return;
      }
    }

    this.startLockRenewal(session);
    await this.registerOwner(session);
    this.startOwnerHeartbeat(session);

    try {
      const control$ = await this.redisSubscriber.subscribeToChannel(this.controlChannel(session.consultationId));
      if (!control$) return;
      session.controlSubscription = control$.subscribe({
        next: (raw: string) => this.handleControlMessage(session.consultationId, raw),
        error: () => {
          /* control-channel errors are non-fatal to the watcher */
        },
      });
    } catch (error) {
      this.logger.warn({
        message: 'Failed to subscribe to live-doc control channel',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Name this instance as the session's owner in the registry (fenced: never over another live
   * owner's registration). Refreshed by {@link startOwnerHeartbeat}; best-effort — an unregistered
   * owner only means a stop routed elsewhere cannot reach it, which is the behaviour before the
   * registry existed.
   */
  private async registerOwner(session: LiveSession, replacing = ''): Promise<void> {
    if (session.shadow) return;
    const record: LiveSessionOwnerRecord = {
      instanceId: this.instanceId,
      podId: hostname(),
      sessionId: session.sessionId ?? null,
      encounterSeq: typeof session.snapshotEncounterSeq === 'number' ? session.snapshotEncounterSeq : null,
      at: new Date().toISOString(),
    };
    try {
      await this.cacheService.eval(
        OWNER_PUT_SCRIPT,
        1,
        this.ownerKey(session.consultationId),
        this.instanceId,
        JSON.stringify(record),
        String(this.OWNER_TTL),
        replacing,
      );
    } catch (error) {
      this.logger.warn({
        message: 'Live-session owner registration failed — a stop routed to another instance cannot be forwarded here',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private startOwnerHeartbeat(session: LiveSession): void {
    if (session.ownerHeartbeatTimer || session.shadow) return;
    const timer = setInterval(() => {
      if (this.sessions.get(session.consultationId) === session) void this.registerOwner(session);
    }, this.ownerHeartbeatMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    session.ownerHeartbeatTimer = timer;
  }

  /** Clear this instance's registration (fenced — another owner's is left intact). */
  private async clearOwner(consultationId: string): Promise<void> {
    try {
      await this.cacheService.eval(OWNER_CLEAR_SCRIPT, 1, this.ownerKey(consultationId), this.instanceId);
    } catch {
      // swallow-ok: the registration expires with its short TTL; a stale one costs one bounded forward wait
    }
  }

  /** The registered owner, or `null` (none, expired, unreadable or malformed). */
  private async readOwner(consultationId: string): Promise<LiveSessionOwnerRecord | null> {
    try {
      const raw = await this.cacheService.get(this.ownerKey(consultationId));
      if (!raw) return null;
      const parsed = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as Partial<LiveSessionOwnerRecord>;
      if (!parsed || typeof parsed.instanceId !== 'string' || parsed.instanceId.length === 0) return null;
      return {
        instanceId: parsed.instanceId,
        podId: typeof parsed.podId === 'string' ? parsed.podId : '',
        sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
        encounterSeq: typeof parsed.encounterSeq === 'number' ? parsed.encounterSeq : null,
        at: typeof parsed.at === 'string' ? parsed.at : '',
      };
    } catch {
      // swallow-ok: an unreadable registration is "no owner known", the behaviour before the registry existed
      return null;
    }
  }

  /**
   * A start found the owner lock held by another instance. Decide whose session this is:
   *
   *  - a LIVE owner (registered, and it answers) keeps it: the start is forwarded and the owner
   *    re-binds its session to the new STT session — `forwarded`;
   *  - an owner that is GONE — registered but silent within {@link FORWARD_START_TIMEOUT_MS}, or a
   *    lock with no registration even after {@link OWNER_REGISTRATION_GRACE_MS} — loses it: this
   *    instance takes the lock over (compare-and-set against the holder it saw), tells a previous
   *    owner that might still be alive to stand down, and seeds the session's note from the last
   *    live snapshot — `taken-over`;
   *  - anything else (the lock moved to a live owner meanwhile) — `denied`, as before.
   */
  private async resolveForeignOwnership(session: LiveSession): Promise<'forwarded' | 'taken-over' | 'denied'> {
    const consultationId = session.consultationId;
    const holder = await this.readLockHolder(consultationId);
    let owner = await this.readOwner(consultationId);
    if (!owner && holder && holder !== this.instanceId) {
      await new Promise((resolve) => setTimeout(resolve, this.OWNER_REGISTRATION_GRACE_MS));
      owner = await this.readOwner(consultationId);
    }
    if (owner && owner.instanceId !== this.instanceId) {
      const forwarded = await this.requestOwner(
        consultationId,
        owner,
        {
          type: 'start.request',
          ...(session.sessionId ? { sessionId: session.sessionId } : {}),
          // TASK-1100 L7b — the whole group, so the owner subscribes to every member.
          ...(session.captureGroup ? { captureGroup: captureGroupOf(session.captureGroup) } : {}),
        },
        this.FORWARD_START_TIMEOUT_MS,
      );
      if (forwarded) return 'forwarded';
    }
    // The owner is gone. Take over only from the holder observed above — never from a lock that a
    // live owner acquired since.
    const expected = owner?.instanceId ?? holder ?? '';
    const result = await this.cacheService.eval(
      LOCK_TAKEOVER_SCRIPT,
      1,
      this.lockKey(consultationId),
      expected,
      this.instanceId,
      String(this.LOCK_TTL),
    );
    if (!(result === 1 || result === '1')) return 'denied';
    this.logger.warn({
      message: 'Live-doc owner did not answer — this instance took the live session over',
      consultationId,
      previousOwnerPodId: owner?.podId ?? null,
    });
    // Replace the gone owner's registration now, so a stop or start routed elsewhere finds this one.
    await this.registerOwner(session, expected);
    await this.safeChannelPublish(this.controlChannel(consultationId), JSON.stringify({ type: 'owner.superseded', instanceId: this.instanceId }));
    await this.seedFromLastSnapshot(session);
    return 'taken-over';
  }

  /** The instance id holding the owner lock, or `null` (free or unreadable). */
  private async readLockHolder(consultationId: string): Promise<string | null> {
    try {
      const raw = await this.cacheService.get(this.lockKey(consultationId));
      return typeof raw === 'string' && raw.length > 0 ? raw : null;
    } catch {
      // swallow-ok: an unreadable lock is treated as free; the takeover is still a compare-and-set
      return null;
    }
  }

  /**
   * Seed a taken-over session's note from the last LIVE snapshot the previous owner published
   * (`…:last`), so the next flush continues that note and a stop right away closes on it rather than
   * on nothing. A terminal (`closed`) snapshot belongs to a finished recording and is not seeded; a
   * session that already has a note keeps it. The persisted sections remain the flush's own resume.
   */
  private async seedFromLastSnapshot(session: LiveSession): Promise<void> {
    if (session.lastPayload) return;
    try {
      const raw = await this.cacheService.get(this.snapshotKey(session.consultationId));
      if (!raw) return;
      const payload = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as LiveSummaryEventDto;
      if (!payload || payload.closed === true || payload.consultationId !== session.consultationId) return;
      if (session.lastPayload) return;
      session.lastPayload = payload;
      this.logger.log({
        message: 'Seeded the taken-over live session from the last live snapshot',
        consultationId: session.consultationId,
        // PHI-safe: a size, never the note.
        summaryChars: (payload.runningSummary ?? '').length,
      });
    } catch (error) {
      this.logger.warn({
        message: 'Last live snapshot could not be read for a taken-over session — it resumes from the persisted note instead',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Start the periodic fenced lock-renewal loop for a session (C5-06). */
  private startLockRenewal(session: LiveSession): void {
    if (session.lockRenewalTimer) return;
    const timer = setInterval(() => {
      void this.renewOwnership(session.consultationId);
    }, this.lockRenewalMs);
    // Never let the renewal loop hold the process open — teardownLocal clears it.
    (timer as unknown as { unref?: () => void }).unref?.();
    session.lockRenewalTimer = timer;
  }

  /** Refresh the owner lock's TTL, but ONLY while this instance still owns it (fenced, C5-06). */
  private async renewOwnership(consultationId: string): Promise<void> {
    try {
      const result = await this.cacheService.eval(LOCK_RENEW_SCRIPT, 1, this.lockKey(consultationId), this.instanceId, String(this.LOCK_TTL));
      if (result === 0 || result === '0') {
        // We no longer own the lock (foreign takeover / eviction). Stand down this
        // instance's watcher so we stop running a duplicate against the new owner —
        // restoring the single-owner invariant mid-session instead of only logging.
        this.logger.warn({ message: 'Live-doc owner lock lost — standing down watcher to preserve single-owner invariant', consultationId });
        this.teardownLocal(this.sessions.get(consultationId));
        return;
      }
      // The frozen-agent pin rides the SAME renewal as the ownership
      // it belongs to, so a long consultation's snapshot can never expire out
      // from under a session that is still being served (risk R3).
      await this.refreshAgentSnapshotTtl(consultationId);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to renew live-doc owner lock',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Extend the frozen-agent key's TTL alongside the fenced owner-lock renewal. */
  private async refreshAgentSnapshotTtl(consultationId: string): Promise<void> {
    try {
      await this.cacheService.expire(this.agentKey(consultationId), this.LOCK_TTL);
    } catch {
      // Non-fatal: the in-memory freeze is authoritative for THIS instance; only
      // cross-instance adoption would degrade (to an identical version-pinned resolve).
    }
  }

  /** Release the owner lock, but ONLY when this instance still owns it (fenced compare-and-delete, C5-06). */
  private async releaseOwnership(consultationId: string): Promise<void> {
    try {
      await this.cacheService.eval(LOCK_RELEASE_SCRIPT, 1, this.lockKey(consultationId), this.instanceId);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to release live-doc owner lock',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * React to a cross-instance control message: `stop.request` → perform the forwarded stop here and
   * answer ({@link serveForwardedStop}); `stop` → local teardown (P1-A), unless a stop is already
   * running here — that stop owns the teardown and writes the handoff, and must not be cut short.
   */
  private handleControlMessage(consultationId: string, raw: string): void {
    let message: { type?: string; instanceId?: string } & Partial<Omit<ForwardedOwnerRequest, 'type'>>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message?.type === 'stop.request') {
      void this.serveForwardedStop(consultationId, message as Partial<ForwardedOwnerRequest>);
      return;
    }
    if (message?.type === 'start.request') {
      void this.serveForwardedStart(consultationId, message as Partial<ForwardedOwnerRequest>);
      return;
    }
    if (message?.type === 'owner.superseded') {
      // Another instance took this session over after this one failed to answer it: the recording
      // continues there, so stand down without a handoff (there is no stop to hand off).
      if (typeof message.instanceId === 'string' && message.instanceId !== this.instanceId) {
        this.logger.warn({ message: 'Live session taken over by another instance — standing down', consultationId });
        this.teardownLocal(this.sessions.get(consultationId));
      }
      return;
    }
    if (message?.type === 'stop') {
      if (this.stopsInFlight.has(consultationId)) return;
      this.teardownLocal(this.sessions.get(consultationId));
    }
  }

  /**
   * Tear down all local resources for a session and drop it from the in-memory map.
   * Deliberately does NOT call `audioBridge.unsubscribeFromResults(sessionId)` — that
   * aborts EVERY reader on the STT session and would kill the captions WS gateway's
   * reader for the same `sessionId`; our own Observable unsubscribe is enough (P1-B).
   */
  private teardownLocal(session?: LiveSession): void {
    if (!session) return;
    this.clearTimer(session);
    if (session.throttleTimer) {
      clearTimeout(session.throttleTimer);
      session.throttleTimer = undefined;
    }
    if (session.lockRenewalTimer) {
      clearInterval(session.lockRenewalTimer);
      session.lockRenewalTimer = undefined;
    }
    if (session.ownerHeartbeatTimer) {
      clearInterval(session.ownerHeartbeatTimer);
      session.ownerHeartbeatTimer = undefined;
    }
    session.abortController?.abort();
    session.sttSubscription?.unsubscribe();
    // TASK-1100 L7b — every member tap; what a torn-down session still held is dropped with it.
    this.unbindCaptureGroup(session, { release: false });
    session.controlSubscription?.unsubscribe();
    // A session object that is no longer the one this instance serves for the consultation (a newer
    // start replaced it while its ownership was being decided) must not release what the CURRENT one
    // holds: the lock and the registration are per instance, not per session object.
    const current = this.sessions.get(session.consultationId);
    if (current !== undefined && current !== session) return;
    void this.clearOwner(session.consultationId);
    // Give up ownership on the way out (fenced — frees only OUR lock; a foreign
    // lock, e.g. on the acquire-denied bail-out path, is left untouched). C5-06.
    void this.releaseOwnership(session.consultationId);
    this.sessions.delete(session.consultationId);
  }

  /**
   * Throttled durable snapshot: upsert ONE PRE_SUMMARY row tagged
   * `metadata.subType = 'LIVE_SOAP_SNAPSHOT'` (create on first write, update the same
   * row thereafter) so the in-progress draft survives a restart/late join without
   * writing a row per tick. `force` (final-on-stop) bypasses the interval throttle.
   */
  /**
   * Encrypt the live SOAP snapshot's plaintext `content` into
   * `encryptedContent` / `contentKeyVersion` before persistence — mirrors
   * `context.service.ts#encryptContent` / `chain-summary.service.ts`. The
   * plaintext `content` column was dropped by the PHI field-encryption
   * migration, so a create/update that skips this silently loses the
   * clinical LIVE_SOAP_SNAPSHOT text at rest.
   */
  private async encryptSnapshotContent(entity: ContextItemEntity): Promise<void> {
    if (!this.contextItemRepository) return;
    await encryptPhiFields(
      this.secretsService,
      'ContextItem content',
      () => this.contextItemRepository!.encryptContentIntoEntity(entity, this.secretsService!),
      this.logger,
    );
  }

  /**
   * TASK-999 (D-2(c)) — persist this flush's NER entities.
   *
   * Before this ticket the live lane extracted entities from the raw transcript, published them
   * and recorded a `nlp.classify-tokens` trajectory step — and wrote none of them. The step is
   * pruned nightly, so a consultation documented entirely through this lane ended with an entity
   * count of zero and no way to recover one.
   *
   * THE DEDUPE RULE, and the reason there is one, are stated in full in
   * `shared/liveNamedEntity.ts`. In one line: every mention is written ONCE, identified by its
   * frozen transcript anchor plus class and text (never by its note offsets, which move on every
   * rewrite), under the session's own PRE_SUMMARY snapshot row — the one document no other
   * extraction path writes `NamedEntity` rows for.
   *
   * BEST-EFFORT, like every other durable write on this path: the clinician's note is already
   * published, and a repository outage must cost an entity row, never a flush. Keys are recorded
   * only once the insert succeeds, so a failed write is retried by the next flush.
   */
  private async persistFlushEntities(session: LiveSession, payload: LiveSummaryEventDto): Promise<void> {
    const repository = this.namedEntityRepository;
    const contextItemId = session.snapshotId;
    const entities = payload.entities ?? [];
    if (!repository || !contextItemId || entities.length === 0) return;

    try {
      const result = await persistLiveNamedEntities({
        entities,
        tenantId: session.tenantId,
        contextItemId,
        seen: session.persistedEntityKeys,
        createMany: (rows) => repository.createMany(rows),
        // The same PHI posture every other durable write on this path uses: soft in dev/test,
        // fail-CLOSED under `SECRETS_PROVIDER=vault` (the plaintext `text` column was dropped,
        // so an unencrypted row would persist an entity with no span at all).
        encrypt: (row) =>
          encryptPhiFields(this.secretsService, 'NamedEntity', () => repository.encryptFieldsIntoEntity(row, this.secretsService!), this.logger),
      });
      if (result.persisted > 0) {
        // PHI-safe: counts only, never a span and never a class.
        this.logger.log({
          message: 'Live NER entities persisted',
          consultationId: session.consultationId,
          contextItemId,
          persisted: result.persisted,
          skipped: result.skipped,
        });
      }
    } catch (error) {
      this.logger.warn({
        message: 'Live NER entities were not persisted (the note was still published)',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async persistDurableSnapshot(session: LiveSession, payload: LiveSummaryEventDto, opts: { force: boolean }): Promise<void> {
    if (!this.contextItemRepository) return;
    //  — WHICH document this snapshot is. `ContextItemType.PRE_SUMMARY`
    // is overloaded (D-22): the context-derived pre-summary and this running-note
    // snapshot are the same enum member, and with more than one document per
    // consultation that ambiguity becomes unresolvable. The key is the session's
    // frozen template slug; null (every earlier row, and a session whose
    // template never resolved) keeps its exact legacy meaning.
    const documentKey = session.templateSnapshot?.slug ?? null;
    const durableSnapshotMs = this.realtimeBudgets.durableSnapshotMs;
    if (!opts.force && (durableSnapshotMs <= 0 || Date.now() - session.lastDurableAt < durableSnapshotMs)) return;
    // TASK-1059 D-08 — a note with no section BODY is not a note. With a template,
    // `buildStructuredSummary([])` still renders every heading over the "not documented" marker, so a
    // session whose flushes all failed wrote a headings-only LIVE_SOAP_SNAPSHOT as an ordinary
    // PRE_SUMMARY item, which the finalizer then reads as the live note. Nothing is persisted until a
    // flush produced content; the degrade reason travels on the published payload, not on a row.
    const hasBody = !!payload.runningSummary?.trim() || (payload.sections ?? []).some((section) => (section.content ?? '').trim().length > 0);
    if (!hasBody) return;

    // A1 — the finalizer's input is a DOCUMENT, so write it as one.
    //
    // This row's `content` is what `harness.finalize` reads as `preSummaryText`
    // (`harness-internal.service.ts#loadLiveSoapSnapshot`). It used to be `payload.runningSummary`
    // — `buildRunningSummary(sections)`, an unlabelled `\n\n` join of the section BODIES — so the
    // finalizer was handed prose whose partition had been discarded and asked for a 13-section
    // note back. It answered with a narrative paragraph, every time.
    //
    // `buildStructuredSummary` is the same sections WITH their titles. Scoped to this ONE write on
    // purpose: `payload.runningSummary` is the NER offset base and the "section content is a
    // contiguous substring of runningSummary" invariant, and neither it nor any consumer of it is
    // touched. Falls back to the flat text when the flush produced no non-empty section (a resumed
    // or degraded note), so a snapshot is never LOST to the new rendering.
    const content = buildStructuredSummary(payload.sections ?? [], session.templateSnapshot?.compiled) || payload.runningSummary?.trim();
    if (!content) return;

    session.lastDurableAt = Date.now();
    // The `agent` block is the LINEAGE HAND-OFF to finalize
    // (Lane C5 reads it off this exact row and stamps `SummaryMeta`). It carries
    // the version PIN, never the prompt bytes, and it is ADDITIVE: `subType`,
    // `lastSegmentId` and `updatedAt` keep their meaning and position, so the
    // existing readers (`findLiveSnapshotRow`, the harness warm-start reader)
    // are untouched. Present only once the session's agent has been frozen.
    const metaData = {
      subType: 'LIVE_SOAP_SNAPSHOT',
      lastSegmentId: session.lastSegmentId,
      updatedAt: payload.updatedAt,
      ...(session.agentSnapshot ? { agent: this.agentLineage(session.agentSnapshot) } : {}),
      // TASK-1050 W2g — the guardrail notices relayed on this lane, PHI-free (ids, keys, checks, policy
      // version). Additive. The item's `guardrailStatus` marker is NOT written here: it is the gateway
      // ingest's, from the evaluation.
      ...(session.guardrailNoticeLog && session.guardrailNoticeLog.length > 0 ? { guardrailNotices: [...session.guardrailNoticeLog] } : {}),
    };

    try {
      if (!session.snapshotEntity) {
        // The snapshot is the running note of ONE encounter: stamp it with the consultation's current
        // encounter, and never reuse a row an earlier encounter wrote (a row written before rows
        // were stamped belongs to encounter 1) — a new encounter starts its own row.
        const encounterSeq = await this.sessionEncounterSeq(session);
        // Deterministic dedup: a prior tick — on THIS
        // instance after a restart, or a racing second instance that slipped past the
        // lock — may already have persisted the live snapshot row. Reuse it instead of
        // minting a SECOND PRE_SUMMARY for the same consultation. Must match on the
        // subType (see findLiveSnapshotRow): `findLatestPreSummary` is NOT subType-aware,
        // so a legacy/case-note PRE_SUMMARY minted AFTER our snapshot would otherwise
        // defeat a naive newest-row guard and create a duplicate LIVE_SOAP_SNAPSHOT.
        const latest = await this.findLiveSnapshotRow(session.consultationId);
        const existing = latest && (encounterSeq === null || (latest.encounterSeq ?? 1) === encounterSeq) ? latest : null;
        if (existing) {
          if (encounterSeq !== null) existing.encounterSeq = encounterSeq;
          existing.content = content;
          // TASK-999 (D-3(a)) — the snapshot's body is REWRITTEN on every durable tick, so its
          // counters are restamped with it. A counter left behind would be a confident number
          // for a note that has since grown, and nothing can check it without a PHI decrypt.
          stampContentCounters(existing, content);
          existing.metaData = metaData;
          if (documentKey) existing.documentKey = documentKey;
          await this.encryptSnapshotContent(existing);
          await this.contextItemRepository.update(existing.id, existing);
          session.snapshotEntity = existing;
          session.snapshotId = existing.id;
          await this.markSnapshotFromOutputNotices(session, existing);
          await this.markSnapshotForOutputLanguage(session, existing);
          this.logger.log({
            message: 'Reused existing live SOAP durable snapshot',
            consultationId: session.consultationId,
            contextItemId: existing.id,
          });
        } else {
          const entity = ContextItemFactory.CreatePreSummary(
            session.tenantId,
            session.consultationId,
            content,
            undefined,
            session.userId ?? 'system',
          );
          stampContentCounters(entity, content);
          entity.metaData = metaData;
          if (encounterSeq !== null) entity.encounterSeq = encounterSeq;
          if (documentKey) entity.documentKey = documentKey;
          await this.encryptSnapshotContent(entity);
          await this.contextItemRepository.create(entity);
          session.snapshotEntity = entity;
          session.snapshotId = entity.id;
          await this.markSnapshotFromOutputNotices(session, entity);
          await this.markSnapshotForOutputLanguage(session, entity);
          this.logger.log({ message: 'Created live SOAP durable snapshot', consultationId: session.consultationId, contextItemId: entity.id });
        }
      } else {
        session.snapshotEntity.content = content;
        stampContentCounters(session.snapshotEntity, content);
        session.snapshotEntity.metaData = metaData;
        if (documentKey) session.snapshotEntity.documentKey = documentKey;
        await this.encryptSnapshotContent(session.snapshotEntity);
        await this.contextItemRepository.update(session.snapshotEntity.id, session.snapshotEntity);
        await this.markSnapshotForOutputLanguage(session, session.snapshotEntity);
      }
    } catch (error) {
      this.logger.warn({
        message: 'Failed to persist live SOAP durable snapshot',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The newest LIVE_SOAP_SNAPSHOT row for a consultation, or null (review I-1).
   * `findLatestPreSummary` returns the newest PRE_SUMMARY of ANY subType, so it can
   * hand back a legacy/case-note pre-summary minted after our snapshot — which would
   * make the durable dedup mint a duplicate live row. Filter on the subType and take
   * the newest.
   *
   * Delegates to the shared repository helper
   * (`ContextItemRepository.findLatestPreSummaryWithDecryptedContent`) instead of
   * hand-rolling the find + subType-filter + newest-wins reduce here — this was one
   * of several copies of that exact logic (harness's `loadLiveSoapSnapshot`,
   * `SummaryService.resolveWarmStartPreSummary` and, before deleted
   * it, the legacy async summary generator's own copy). No
   * `secrets` is passed: this caller only ever reads `.metaData` off the row (agent
   * lineage / dedup identity), never `.content`, so there is nothing to decrypt and
   * no behaviour change from skipping it.
   */
  /**
   * TASK-1050 finding D — the snapshot item this session just bound (created, or reused after a
   * restart) could not be named in the note call's `response_items`, so it is marked from the notices
   * that call answered with (an outbound warning → WARNED; never downgraded). Best-effort: a failed
   * marker write never fails the snapshot write.
   */
  private async markSnapshotFromOutputNotices(session: LiveSession, item: ContextItemEntity): Promise<void> {
    const notices = session.guardrailTurn?.outputNotices;
    if (!this.contextItemRepository || !notices || notices.length === 0) return;
    try {
      await markGeneratedItemFromNotices({ contextItems: this.contextItemRepository }, item, notices);
    } catch (error) {
      this.logger.warn({
        message: 'Could not mark the live snapshot from its guardrail notices',
        consultationId: session.consultationId,
        contextItemId: item.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1181 (OD-3) — mark the snapshot WARNED once a note turn of this session came back
   * `unresolved` from TEXT's output-language guard. Never downgrades a stronger marker; best-effort: a
   * failed marker write never fails the snapshot write.
   */
  private async markSnapshotForOutputLanguage(session: LiveSession, item: ContextItemEntity): Promise<void> {
    if (!session.outputLanguageUnresolved || !this.contextItemRepository) return;
    try {
      await markGeneratedItemFromOutputLanguage({ contextItems: this.contextItemRepository }, item, 'unresolved');
    } catch (error) {
      this.logger.warn({
        message: 'Could not flag the live snapshot for its output language',
        consultationId: session.consultationId,
        contextItemId: item.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The encounter this session records into — read once, on first need, and kept: an encounter
   * cannot change while a session records. Shared by the snapshot row and the section writes, so
   * both are stamped with the same encounter. `null` when it cannot be read.
   */
  private async sessionEncounterSeq(session: LiveSession): Promise<number | null> {
    if (session.snapshotEncounterSeq === undefined) {
      session.snapshotEncounterSeq = await this.readCurrentEncounterSeq(session.consultationId);
    }
    return session.snapshotEncounterSeq;
  }

  /** The consultation's current encounter, or `null` when it cannot be read (best-effort). */
  private async readCurrentEncounterSeq(consultationId: string): Promise<number | null> {
    if (!this.consultationRepository) return null;
    try {
      const seq = (await this.consultationRepository.findById(consultationId))?.currentEncounterSeq;
      return typeof seq === 'number' ? seq : null;
    } catch {
      return null;
    }
  }

  private async findLiveSnapshotRow(consultationId: string): Promise<ContextItemEntity | null> {
    if (!this.contextItemRepository) return null;
    const { entity } = await this.contextItemRepository.findLatestPreSummaryWithDecryptedContent(consultationId, undefined, {
      subType: 'LIVE_SOAP_SNAPSHOT',
    });
    return entity;
  }

  /**
   * Assemble the live TEXT user prompt. Once a note exists we
   * send it plus only the new transcript delta ("update the note") instead of the
   * whole transcript, keeping prompt size bounded; the first flush sends the delta
   * as the initial transcript.
   */
  /**
   * The stable lead-in for one flush: WHO the model is (governed, tenant-owned)
   * plus WHAT it must emit (compiled, platform-owned).
   *
   * These two are separable and only one of them is negotiable. A tenant's
   * governed prompt legitimately owns role, tone and clinical emphasis. It must
   * NOT be able to describe a different document than the strict schema the
   * response is decoded against — a model told in prose to write a SOAP note
   * while being constrained to a discharge summary has been given two
   * incompatible jobs, and which one wins depends on the provider. So the
   * structural instruction is always the SESSION TEMPLATE's, appended when the
   * governed prompt does not already carry it verbatim (the seeded SYSTEM
   * default does, which is why the common path appends nothing and the prompt
   * bytes are unchanged).
   *
   * On the `code-default` tier there is no governed prompt at all, so the whole
   * prefix is derived from the session's template — that tier previously served
   * the four SOAP headings unconditionally, which is precisely what made a
   * tenant's own shape unreachable.
   */
  private stablePrefixFor(agent: FrozenLiveAgentSnapshot, template: ResolvedDocumentTemplate): string {
    if (agent.resolvedFrom === 'code-default') {
      return buildStableUserPrefix(template.compiled);
    }
    return agent.stableUserPrefix.includes(template.compiled.promptInstruction)
      ? agent.stableUserPrefix
      : `${agent.stableUserPrefix}\n\n${template.compiled.promptInstruction}`;
  }

  /**
   * TASK-932 §3.7 — the OPERATING FRAME: the steps a partial-summary turn actually performs (four,
   * or five when the platform-default output language is stated — see below).
   *
   * ## Why this is not in the department body
   *
   * The v3 department corpus is the CLINICAL instruction — what belongs under which heading,
   * which source may supply it, how a date is written. It is the customer's signed-off content
   * and this ticket does not touch a byte of it. What it does not say, because it predates the
   * realtime lane, is how a TURN works: that the transcript arriving is partial and possibly
   * code-switched, that a running note already exists and must be extended rather than restarted,
   * and that the output language is a separate axis from the transcript's.
   *
   * Every one of those is a property of the RUNTIME, identical for all 22 department bodies, so
   * stating it once here is what keeps it out of 22 prompts that would then drift.
   *
   * ## The steps, and why each is stated
   *
   *  1. TRANSLATE INTERNALLY. Malayalam-English code-switching is the default STT posture
   *     (`ASR_PARAMETERS.decoding.languageMode: 'ml-en'`, code-switching on), so a turn routinely
   *     arrives mixed. Left unsaid, the model mirrors whatever language dominates the last few
   *     seconds and the note changes language mid-consultation.
   *  2. MERGE, don't restart. The prior note is already in the prompt (`Current <title> so far`),
   *     but "here is your previous output" is not an instruction to preserve it.
   *  3. (only when no tenant policy owns it) the OUTPUT LANGUAGE — the section below.
   *  4. FILL the resolved template's sections, BY KEY. The section list is the compiled
   *     template's own, so a department shape and its prompt cannot disagree.
   *  5. The consultation is still running, so no closing summary.
   *
   * Numbered as emitted, so the list never has a gap when the language step is absent.
   *
   * ## The output language (TASK-1001; owner decision 2026-09-23)
   *
   * A step used to state the note's OUTPUT LANGUAGE, GENERATED from the consultation's declared
   * `summaryLanguage`. ALaaS declares `ml-en` — the STT code-switch MODE, "Malayalam-led, English
   * mixed" — the resolver took its primary subtag, and the frame instructed Malayalam. TASK-1001 L3
   * then removed the step entirely, leaving the language to a tenant policy fragment; with no
   * fragment the department body decided, and ~40 places in the clinical corpus say "the section
   * content MUST be in the conversation language" — which, for a code-switched consultation, is a
   * code-switched note.
   *
   * The owner settled it: *"The summarization (both pre-summary and summary) is still in English,
   * by admin configuration OR by default."* So the step is back, with a different SOURCE and a
   * different condition (`resolveOutputLanguage`):
   *  - the tenant's output-language POLICY FRAGMENT selected for this call ⇒ `outputLanguage` is
   *    `null` and NO step is emitted — the tenant's text owns the language, and a second, generated
   *    statement beside it would be two answers to one question;
   *  - otherwise ⇒ the PLATFORM DEFAULT (`consultation.summary.outputLanguage`, English), stated
   *    by name. Never the consultation's declared language, which describes what is SPOKEN.
   *
   * The default step does two things a bare "write in English" would not:
   *  - it NAMES and overrides the corpus's own "write content in the conversation language" clause.
   *    The 2026-08-10 lesson on the v1-compat summary (`summary-prompt.builder.ts`
   *    `languageDirective`): a generic label loses to that specific in-template instruction, so the
   *    directive must name the conflict it overrides;
   *  - it keeps "Keep the section keys and headings exactly as given, in English." That clause is
   *    load-bearing (finding S-4): ALaaS merges sections by byte-identical title when one identity
   *    is generic, so a translated heading inserts a twin section nothing ever removes.
   * `live-documentation.operating-frame.task1001.test.ts` pins both.
   */
  private operatingFrame(template: ResolvedDocumentTemplate, outputLanguage: OutputLanguage | null): string {
    const sectionKeys = template.compiled.sectionKeys;
    const steps = [
      "The transcript is PARTIAL and may be code-switched or not in English. Read it in whatever language it is in and understand it in English internally; never transcribe another language's words into the note untranslated.",
      // TASK-1181 F1 — "keep everything" used to win over "write in English" on the 2B model, so a
      // running note that once carried Malayalam carried it into every later turn (README §2.3).
      'This is an UPDATE, not a fresh note. Keep everything the running note above already records, extend a section the new transcript adds to, and revise one only where the new transcript contradicts it. Keep its content, not its language: any word it carries that is not English (Malayalam script, romanised Malayalam, or a bracketed gloss) is rewritten as its English meaning.',
      ...(outputLanguage ? [defaultOutputLanguageInstruction(outputLanguage.name)] : []),
      `Fill the sections of this document and no others, using these keys exactly: ${sectionKeys.join(', ')}. A section the consultation has not reached is null — never a placeholder, never invented content.`,
      'The consultation is still in progress. Write no closing summary, no sign-off and no statement that the encounter has ended.',
    ];

    return ['', '', 'HOW TO PRODUCE THIS TURN:', ...steps.map((step, idx) => `${idx + 1}. ${step}`)].join('\n');
  }

  /**
   * TASK-1001 — the platform-default output language this session states, resolved ONCE and frozen
   * (see {@link LiveSession.platformOutputLanguagePromise}).
   */
  private sessionPlatformOutputLanguage(session: LiveSession): Promise<string> {
    session.platformOutputLanguagePromise ??= this.resolvePlatformOutputLanguage(session.tenantId);
    return session.platformOutputLanguagePromise;
  }

  /**
   * TASK-1001 (owner decision 2026-09-23) — the resolved value of `consultation.summary.outputLanguage`
   * for `tenantId`, as an OUTPUT tag.
   *
   * Never throws, on the same posture as {@link resolveAgenticContext}: this sits on the live flush
   * and on the durable handoff, and a settings-backend failure must degrade to the descriptor's code
   * default (English) — logged — rather than cost the clinician a note. An unwired settings graph
   * (the positional fixtures, background compositions) answers the same default.
   */
  private async resolvePlatformOutputLanguage(tenantId: string): Promise<string> {
    if (!this.effectiveSettings) return OUTPUT_LANGUAGE_DEFAULT;
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_OUTPUT_LANGUAGE_KEY, { tenantId });
      return platformOutputLanguage(resolved.value).tag;
    } catch (error) {
      this.logger.warn({
        message: 'consultation.summary.outputLanguage could not be resolved — stating the code-default output language',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return OUTPUT_LANGUAGE_DEFAULT;
    }
  }

  /**
   * TASK-939 §2.2 — render the prior note for the PROMPT, with its structure intact.
   *
   * `buildRunningSummary` drops every title and key and returns a flat `\n\n` join of bodies. As
   * the prompt's "note so far" that was the defect's engine: the model was shown unlabelled prose
   * and asked for a keyed document, so it re-partitioned and re-emitted everything, every turn.
   * Feeding it back BY KEY means a turn can address one section without reconstructing the rest —
   * which is what makes the additive contract expressible at all.
   *
   * The key is named alongside the title because the turn schema is keyed: a model that reads
   * "Objective (objective)" knows which property to put its addition under.
   *
   * Empty sections are listed too, as `(nothing recorded yet)`. Omitting them invites the model to
   * treat the section as absent from the template rather than as not yet reached, and the compiled
   * schema requires every key regardless.
   */
  private renderPriorNote(sections: readonly LiveSummarySectionDto[], compiled: CompiledDocumentTemplate): string {
    if (sections.length === 0) return '';

    const titles = new Map(compiled.checklist.map((entry) => [entry.key, entry.title]));
    const keyByTitle = new Map(compiled.checklist.map((entry) => [entry.title.trim().toLowerCase(), entry.key]));
    const aligned = sections.length === compiled.sectionKeys.length;

    // Walk what we ACTUALLY HAVE, not the template's key list. The prose parser has a fallback
    // shape — one `Running Summary` section carrying the whole output when no heading matched — and
    // driving this off `sectionKeys` silently rendered every section as "(nothing recorded yet)" for
    // such a note, so the prior note vanished from the prompt and the model started over. Same
    // class of bug as re-keying the degrade path: the authoritative shape is the note, not the
    // template.
    const covered = new Set<string>();
    const rendered = sections.map((section, idx) => {
      const key = aligned ? compiled.sectionKeys[idx] : keyByTitle.get(section.title.trim().toLowerCase());
      if (key) covered.add(key);
      const body = (section.content ?? '').trim();
      // The key is named beside the title because the turn schema is KEYED: a model reading
      // "Objective (objective)" knows which property its addition belongs under. A section with no
      // resolvable key (the fallback) is rendered by title alone rather than mislabelled.
      const heading = key ? `## ${titles.get(key) ?? section.title} (${key})` : `## ${section.title}`;
      return `${heading}\n${body.length > 0 ? body : '(nothing recorded yet)'}`;
    });

    // Template sections the note has not reached are listed too. Omitting them invites the model to
    // treat a section as absent from the document rather than as not yet discussed, and the turn
    // schema requires every key regardless.
    for (const key of compiled.sectionKeys) {
      if (covered.has(key)) continue;
      rendered.push(`## ${titles.get(key) ?? key} (${key})\n(nothing recorded yet)`);
    }

    return rendered.join('\n\n');
  }

  /**
   * TASK-939 R7 — how many characters the clinician had ALREADY READ that this turn rewrote.
   *
   * For each section, if the new body still STARTS WITH the old one, nothing the reader had seen
   * changed and the churn is zero however much was added. Otherwise the whole prior body was
   * rewritten, and its length is what churned.
   *
   * Measured on the before/after NOTE rather than on the write list, deliberately: the write list is
   * this code's own claim about what it did, and a metric that reads it could never catch an append
   * path that silently replaced. The prefix test is the same invariant the accumulation test and the
   * replay harness assert, so one number means the same thing in all three.
   *
   * Sections are paired POSITIONALLY, which is how the whole realtime lane pairs them; a turn that
   * changed the section COUNT (the first turn of a session, or a degrade to the prose fallback) has
   * no comparable predecessor for the extra sections, so those contribute nothing.
   */
  private noteChurnChars(before: readonly LiveSummarySectionDto[], after: readonly LiveSummarySectionDto[]): number {
    let churn = 0;
    for (const [idx, priorSection] of before.entries()) {
      const prior = (priorSection.content ?? '').trim();
      if (prior.length === 0) continue;
      const next = (after[idx]?.content ?? '').trim();
      if (!next.startsWith(prior)) churn += prior.length;
    }
    return churn;
  }

  /**
   * One live turn's prompt as {@link LivePromptParts}: the INSTRUCTIONS and the delimited DATA,
   * composed into the system and user messages by `composeLivePromptParts`.
   *
   * Instructions, in order: the stable lead-in (byte-identical across every flush of a session —
   * the prefix-cache anchor), the turn directive, the elision note (only when something was
   * elided), the REFERENCE-ONLY rule (only when a reference block is present), the operating frame
   * (the turn's procedure) and the turn contract LAST (the output contract, nearest the generation
   * point, where a model honours it most reliably).
   *
   * Data blocks, in the order the single user prompt used to carry them: the transcript (so far /
   * since the last update), the note so far, the clinician's notes/labs, then the CLIENT-context
   * blocks — `Recent Vitals` and `PREVIOUS CASE NOTES SUMMARY` (the department templates'
   * source-of-truth T3/T4 tiers, labelled with the exact names those templates give them), the
   * client's lab results and the patient's EARLIER visits today. An empty block is skipped, so a
   * session with none of the optional material produces exactly the blocks it did before.
   */
  private buildLivePromptParts(
    priorNote: string,
    delta: string,
    notes: string,
    elided = false,
    stablePrefix: string = LIVE_DOCUMENT_STABLE_SYSTEM_PREFIX,
    // the resolved template's own title, so the instructions name the document the response
    // schema actually describes.
    documentTitle: string = PLATFORM_TEMPLATE.compiled.title,
    // TASK-932 §3.7 — the operating frame, already rendered.
    operatingFrame = '',
    // TASK-939 OD-2(a) — the turn contract's prose half (`turnInstruction`), already rendered.
    // Empty ⇒ the pre-ticket whole-document directive.
    turnContract = '',
    // What the CLIENT sent at `open`, already rendered by the shared reader.
    clientVitals?: string,
    clientPreviousVisits?: string,
    // TASK-1020 — the same-day prequel and the client's lab results.
    carry?: { sameDayPrequel?: string; testResults?: string; vitalsStatedToday?: string },
    // `agentic.context.realtimePrompt.maxTokens` — enforced at composition (`composeLivePromptParts`).
    promptTokenBudget?: number,
  ): LivePromptParts {
    const hasPriorNote = priorNote.trim().length > 0;
    // TASK-939 — under the turn contract the directive is about the CONTRIBUTION, not about the
    // document: "update the existing note" invited the model to hand back the note.
    const deltaInstruction = turnContract
      ? hasPriorNote
        ? `Report what the new transcript adds to the ${documentTitle} in the data sections, as clinical text in each section's own voice. Do not reproduce the note, and never describe the note or the update.`
        : `This is the first turn of this ${documentTitle}: report what the transcript in the data sections establishes.`
      : hasPriorNote
        ? `Update the existing ${documentTitle} in the data sections using ONLY the new transcript since the last update; keep prior content unless it is contradicted.`
        : `From the transcript and any clinician notes/labs in the data sections, produce the running ${documentTitle} now.`;
    // In windowed mode an over-cap backlog drops its oldest part. Say so: a partial window
    // presented as the whole encounter would invite the model to treat absent findings as absent
    // from the visit.
    const elisionNote = elided
      ? `NOTE: earlier transcript from this update was elided to fit the context window; the ${documentTitle} in the data sections already reflects it. Do not treat its absence as new information.`
      : '';
    // History hygiene, as on the finalizer: a passage the history blocks repeat is carried once, and a
    // line that only restates the clinic vitals `Recent Vitals` dates is dropped.
    const [previousVisits, sameDayPrequel] = dedupeHistoryTexts(
      [clientPreviousVisits?.trim() ?? '', carry?.sameDayPrequel?.trim() ?? ''],
      clinicReadingTexts(clientVitals?.trim() ? [clientVitals.trim()] : []),
    );
    const testResults = carry?.testResults?.trim() ?? '';
    // TASK-1022 — the three reference blocks are REFERENCE, not dictation. One rule line, absent
    // when none is present. `Recent Vitals` stays outside it: the templates' VITALS rule governs it.
    const referenceRule =
      previousVisits || testResults || sameDayPrequel
        ? "REFERENCE ONLY — the PREVIOUS CASE NOTES SUMMARY, TEST RESULTS and SAME-DAY EARLIER VISIT(S) data sections are reference, not dictation: record from them only what the clinician refers to in the current transcript (or what a section's own SOURCE rule takes from the prior record); do not copy them into today's sections on their own."
        : '';

    // TASK-1047 FC-2 — each instruction a STATIC keyed part: template-, language- and
    // platform-derived text only (the title and section keys come from the governed template).
    const instructionParts: OutputContractPart[] = [
      { key: 'live-stable-prefix', text: stablePrefix },
      { key: 'live-turn-directive', text: deltaInstruction },
      { key: 'live-elision-note', text: elisionNote },
      { key: 'live-reference-rule', text: referenceRule },
      { key: 'live-operating-frame', text: operatingFrame },
      { key: 'live-turn-contract', text: turnContract },
    ]
      .map((part) => ({ key: part.key, text: part.text.trim() }))
      .filter((part) => part.text.length > 0);

    return {
      instructions: instructionParts.map((part) => part.text).join('\n\n'),
      instructionParts,
      // TASK-1047 D9 — the per-consultation context first (it is identical on every flush, so an
      // engine's prefix cache reuses it), then what grows: the clinician's notes, the note so far,
      // and the transcript LAST.
      blocks: [
        // A reading recorded on an earlier day says so too, under the name the templates give the tier.
        {
          key: 'recent_vitals',
          label: vitalsAreHistory(clientVitals ?? '') ? historyLabel('Recent Vitals') : 'Recent Vitals',
          content: clientVitals?.trim() || null,
        },
        // TASK-1074 item 2 — the readings this consultation states today (or that none was), beside the clinic's.
        {
          key: 'vitals_stated_today',
          // TASK-1075 item 1 — this ENCOUNTER's: "the only vitals of this visit" read encounter 1's BP as encounter 2's.
          label: "Vitals stated in this encounter — the only vitals of today's examination",
          content: carry?.vitalsStatedToday?.trim() || null,
        },
        // Earlier records say so in their label; the name the department templates use stays in it.
        { key: 'previous_case_notes_summary', label: historyLabel('PREVIOUS CASE NOTES SUMMARY'), content: previousVisits || null },
        { key: 'test_results', label: 'TEST RESULTS', content: testResults || null },
        { key: 'same_day_prequel_summary', label: historyLabel('SAME-DAY EARLIER VISIT(S)'), content: sameDayPrequel || null },
        { key: 'clinician_notes', label: 'Clinician notes / labs', content: notes || null },
        { key: 'current_note', label: `Current ${documentTitle} so far`, content: hasPriorNote ? priorNote : null },
        { key: 'transcript', label: hasPriorNote ? 'New transcript since last update' : 'Transcript so far', content: delta },
      ],
      ...(promptTokenBudget && promptTokenBudget > 0 ? { promptTokenBudget } : {}),
    };
  }

  /**
   * Resolve the effective `agentic.context.*` knobs for `tenantId`.
   *
   * Precedence, highest first:
   *   1. a value STORED through the settings-registry write route (`sourceScope: 'global-kv'`)
   *   2. a `LIVE_DOC_*` / `AGENTIC_CONTEXT_*` env override
   *   3. the descriptor code default (`AGENTIC_CONTEXT_DEFAULTS`)
   *
   * Env deliberately LOSES to a stored value: the registry is the control plane,
   * and a knob a super admin can see in the catalog must be the knob that governs.
   * When nothing is stored, (2)/(3) reproduce the pre-B1 behaviour exactly, so an
   * untouched deployment is unaffected.
   *
   * Resolved PER CALL rather than cached on the instance — that constructor freeze
   * is precisely what made the control plane decorative. The underlying facade
   * reads an in-memory snapshot (`AppSettingsService`, refreshed on write and on a
   * 45s cron), so six lookups per flush cost no I/O. NOTE: because that snapshot is
   * per-instance, a write is immediate on the writing API instance and converges on
   * others within one cron tick.
   *
   * Never throws: a settings-backend failure degrades to env/defaults, because this
   * sits on the live flush path.
   */
  async resolveAgenticContext(tenantId: string): Promise<AgenticContextKnobs> {
    const fallback = this.envFallbackContext();
    if (!this.effectiveSettings) {
      this.lastAgenticContext = fallback;
      return fallback;
    }

    try {
      const ctx = { tenantId };
      const [delta, threshold, idle, mode, budget, minInterval, promptBudget] = await Promise.all([
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}liveDelta.maxChars`, ctx),
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}liveFlush.segmentThreshold`, ctx),
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}liveFlush.idleMs`, ctx),
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}transcript.mode`, ctx),
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}tokenBudget.perRun`, ctx),
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}liveFlush.minIntervalMs`, ctx),
        this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}realtimePrompt.maxTokens`, ctx),
      ]);
      const resolved: AgenticContextKnobs = {
        liveDeltaMaxChars: storedNumber(delta) ?? fallback.liveDeltaMaxChars,
        segmentThreshold: storedNumber(threshold) ?? fallback.segmentThreshold,
        idleMs: storedNumber(idle) ?? fallback.idleMs,
        transcriptMode: storedMode(mode) ?? fallback.transcriptMode,
        tokenBudgetPerRun: storedNumber(budget) ?? fallback.tokenBudgetPerRun,
        minIntervalMs: storedNumber(minInterval) ?? fallback.minIntervalMs,
        realtimePromptMaxTokens: storedNumber(promptBudget) ?? fallback.realtimePromptMaxTokens,
      };
      this.lastAgenticContext = resolved;
      return resolved;
    } catch (error) {
      this.logger.warn({
        message: 'agentic.context.* resolution failed — falling back to env/code defaults for this flush',
        error: error instanceof Error ? error.message : String(error),
      });
      this.lastAgenticContext = fallback;
      return fallback;
    }
  }

  /**
   * TASK-891 B1 — resolve the EFFECTIVE realtime TEXT budget for this flush and cache it
   * on the instance for the three HTTP hops that read it (`postTextGenerate`,
   * `proposeCorrections`, `extractImportantFindings`), all of which run inside the flush
   * that resolved it.
   *
   * Precedence, matching the `agentic.context.*` siblings: STORED VALUE → env override →
   * descriptor code default. Env deliberately LOSES to a stored value, because the
   * registry is the control plane and a budget that needs a redeploy to move is the
   * defect this key exists to fix.
   *
   * Never throws: a settings-backend failure keeps the env/default budget for this flush
   * rather than failing the note the clinician is waiting for.
   */
  /**
   * TASK-940 — the realtime budgets for THIS flush.
   *
   * Seven knobs that were `Number(configService.get('LIVE_DOC_…') ?? literal)` in
   * the constructor, so every one of them was a redeploy. Same contract and same
   * failure posture as {@link resolveTextTimeoutMs}: a stored row wins, env is an
   * override that loses to it, and an unresolvable read KEEPS THE PREVIOUS ANSWER
   * for this flush rather than lurching to a default mid-consultation.
   *
   * Resolved as one batch and assigned once, so a consumer can never observe a
   * half-updated set — `writeStats` reading a new TTL beside an old heartbeat
   * would be a state no registry write ever asked for.
   */
  async resolveRealtimeBudgets(tenantId: string): Promise<RealtimeBudgets> {
    const fallback = this.realtimeBudgetFallback();
    if (!this.effectiveSettings) {
      this.realtimeBudgets = fallback;
      return fallback;
    }
    const ctx = { tenantId };
    try {
      const [heartbeat, durable, statsTtl, maxTokens, gTimeout, gRetries, gBackoff] = await Promise.all([
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_HEARTBEAT_MS_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_DURABLE_SNAPSHOT_MS_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_STATS_TTL_SEC_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_TEXT_MAX_TOKENS_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_GROUNDEDNESS_TIMEOUT_MS_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_GROUNDEDNESS_MAX_RETRIES_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_GROUNDEDNESS_RETRY_BACKOFF_MS_KEY, ctx),
      ]);
      // `storedNumber` returns undefined for a `code-default` source, which is what
      // lets a kept env override win over the descriptor default without ever
      // beating a real stored row.
      this.realtimeBudgets = {
        heartbeatMs: storedNumber(heartbeat) ?? fallback.heartbeatMs,
        // 0 is MEANINGFUL here (it disables periodic durable writes), so this must
        // never be written as `|| fallback` — `??` is load-bearing.
        durableSnapshotMs: storedNumber(durable) ?? fallback.durableSnapshotMs,
        statsTtlSec: storedNumber(statsTtl) ?? fallback.statsTtlSec,
        textMaxTokens: storedNumber(maxTokens) ?? fallback.textMaxTokens,
        groundednessTimeoutMs: storedNumber(gTimeout) ?? fallback.groundednessTimeoutMs,
        groundednessMaxRetries: storedNumber(gRetries) ?? fallback.groundednessMaxRetries,
        groundednessRetryBackoffMs: storedNumber(gBackoff) ?? fallback.groundednessRetryBackoffMs,
      };
    } catch (error) {
      this.logger.warn({
        message: 'consultation.realtime.* budget resolution failed — keeping the previous values for this flush',
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // Push the three groundedness budgets into the object the tool registry holds
    // by identity. Done unconditionally, including on the catch path, so the
    // registry and this snapshot can never disagree about the current answer.
    this.groundednessToolBudgets.timeoutMs = this.realtimeBudgets.groundednessTimeoutMs;
    this.groundednessToolBudgets.maxRetries = this.realtimeBudgets.groundednessMaxRetries;
    this.groundednessToolBudgets.retryBackoffMs = this.realtimeBudgets.groundednessRetryBackoffMs;
    return this.realtimeBudgets;
  }

  /** env override (where one survives) → descriptor code default. */
  private realtimeBudgetFallback(): RealtimeBudgets {
    const env = this.envRealtimeBudgets;
    return {
      // `heartbeatMs` and `statsTtlSec` had their env names retired — nothing set
      // either one in any deployment OR any fixture — so the descriptor default IS
      // the pre-resolution value for them.
      heartbeatMs: CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_HEARTBEAT_MS_KEY],
      statsTtlSec: CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_STATS_TTL_SEC_KEY],
      // `??` is load-bearing: 0 is a MEANINGFUL value here (it disables periodic
      // durable writes) and a fixture relies on passing it, so `||` would silently
      // promote an explicit "never" to the 30 s default.
      durableSnapshotMs: env.durableSnapshotMs ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_DURABLE_SNAPSHOT_MS_KEY],
      textMaxTokens: env.textMaxTokens ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_TEXT_MAX_TOKENS_KEY],
      groundednessTimeoutMs: env.groundednessTimeoutMs ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_GROUNDEDNESS_TIMEOUT_MS_KEY],
      groundednessMaxRetries: env.groundednessMaxRetries ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_GROUNDEDNESS_MAX_RETRIES_KEY],
      groundednessRetryBackoffMs:
        env.groundednessRetryBackoffMs ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_GROUNDEDNESS_RETRY_BACKOFF_MS_KEY],
    };
  }

  private async resolveTextTimeoutMs(tenantId: string): Promise<number> {
    const fallback = this.envTextTimeoutMs ?? CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY];
    if (!this.effectiveSettings) {
      this.textTimeoutMs = fallback;
      return fallback;
    }
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY, { tenantId });
      this.textTimeoutMs = storedNumber(resolved) ?? fallback;
    } catch (error) {
      this.logger.warn({
        message: 'consultation.realtime.textTimeoutMs resolution failed — keeping the env/code default for this flush',
        error: error instanceof Error ? error.message : String(error),
      });
      this.textTimeoutMs = fallback;
    }
    return this.textTimeoutMs;
  }

  /**
   * TASK-932 D-4 - the groundedness gate for THIS flush.
   *
   * `liveDoc.groundedness.enabled` moved from `LIVE_DOC_GROUNDEDNESS_ENABLED`
   * (read once in the constructor, so enabling it needed a restart and could
   * never be scoped to a tenant) to the `global-kv` cascade. Same shape and same
   * failure posture as {@link resolveTextTimeoutMs}: a stored row wins, an
   * unresolvable read keeps the previous answer for this flush rather than
   * flipping a clinical gate on a transient control-plane blip.
   *
   * Writing through `toolEnvDefaults` (held by identity) is what makes the new
   * value visible to `LiveToolRegistry.isEnabled` — a session's frozen tool plan
   * still wins, exactly as before; this only moves the `enabled: null` default.
   */
  private async resolveGroundednessEnabled(tenantId: string): Promise<boolean> {
    const fallback = this.envGroundednessEnabled ?? false;
    if (!this.effectiveSettings) {
      this.groundednessEnabled = fallback;
      this.toolEnvDefaults.groundedness = fallback;
      return fallback;
    }
    try {
      const resolved = await this.effectiveSettings.resolveEffective(LIVE_DOC_GROUNDEDNESS_ENABLED_KEY, { tenantId });
      this.groundednessEnabled = resolved.sourceScope === 'code-default' ? fallback : resolved.value === true;
    } catch (error) {
      this.logger.warn({
        message: 'liveDoc.groundedness.enabled resolution failed — keeping the previous answer for this flush',
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this.toolEnvDefaults.groundedness = this.groundednessEnabled;
    return this.groundednessEnabled;
  }

  /** The env-override → code-default knobs, i.e. the pre-B1 resolution. */
  private envFallbackContext(): AgenticContextKnobs {
    return {
      liveDeltaMaxChars: this.envLiveDeltaMaxChars ?? AGENTIC_CONTEXT_DEFAULTS['liveDelta.maxChars'],
      segmentThreshold: this.envSegmentThreshold ?? AGENTIC_CONTEXT_DEFAULTS['liveFlush.segmentThreshold'],
      idleMs: this.envDebounceMs ?? AGENTIC_CONTEXT_DEFAULTS['liveFlush.idleMs'],
      minIntervalMs: this.envMinIntervalMs ?? AGENTIC_CONTEXT_DEFAULTS['liveFlush.minIntervalMs'],
      transcriptMode: this.envTranscriptMode ?? AGENTIC_CONTEXT_DEFAULTS['transcript.mode'],
      tokenBudgetPerRun: this.envTokenBudgetPerRun ?? AGENTIC_CONTEXT_DEFAULTS['tokenBudget.perRun'],
      realtimePromptMaxTokens: AGENTIC_CONTEXT_DEFAULTS['realtimePrompt.maxTokens'],
    };
  }

  /**
   * TASK-930 (G-1) — `RealtimeCapabilities.resolveAgent`: a slug-form `core.agent` reference to
   * the agent's TASK, so the lane dispatches on what the agent IS.
   *
   * Until this ticket the hook was unimplemented, so `CoreAgentHandler` fell back to
   * `TEXT_GENERATION` for every slug-form reference and the seeded graphs' ASR and NER nodes each
   * GENERATED A NOTE instead of transcribing / extracting. Nothing errored — the lane simply did
   * the wrong work, three times per flush.
   *
   * FAIL CLOSED, exactly as `resolveRealtimeTextAgent` does, and for the same reason: an unknown,
   * unpublished or cross-tenant slug is one 404 out of `AgentResolverService` (404-over-403) and a
   * version pin that no longer matches the active published version is a 409. Both THROW, and the
   * executor turns the throw into a named degrade — nothing is generated in the node's place.
   *
   * Two references resolve to `null` rather than throwing, and the difference from the paragraph
   * above is deliberate. A TASK-form reference is the code-built platform lane naming the tenant's
   * ASSIGNED agent for a task, which the handler already dispatches on directly. And a composition
   * with no resolver at all cannot ANSWER the question, so it keeps the hook's declared
   * absent-means-fallback semantics: that is a wiring state, not a tenant's agent gone missing, and
   * turning it into a per-node degrade would take out every lane in a stack that predates this
   * ticket. Production always wires it (`LiveDocumentationServiceModule` imports
   * `AgentServiceModule`), so the fail-closed branches below are the ones that run.
   */
  private async resolveRealtimeAgentView(ref: RealtimeAgentRef, tenantId: string): Promise<RealtimeResolvedAgentView | null> {
    const { slug, versionNumber } = ref as { slug?: string; versionNumber?: number };
    if (slug === undefined || !this.agentResolver) return null;
    // TASK-958 F11 — a read-out of what an agent IS (task, schemas, parameters); it
    // spends nothing, so an unusable credential binding must not hide the agent.
    // TASK-1182 AC-1 — a pin is SERVED: the pinned version's own row, or the resolver's named 404
    // (`AGENT_VERSION_UNSERVABLE`), which the executor turns into a named degrade.
    const resolved =
      versionNumber !== undefined && this.agentVersions
        ? await this.agentVersions.resolveVersion({ tenantId, slug, versionNumber }, { primaryBinding: 'mark' })
        : await this.agentResolver.resolve({ tenantId, agentSlug: slug, primaryBinding: 'mark' });
    // Unwired fallback only: without the pinned resolver, a pin the active version does not match is refused.
    if (versionNumber !== undefined && resolved.versionNumber !== versionNumber) {
      throw new ConflictException({
        code: 'AGENT_VERSION_DRIFT',
        message: `Agent '${resolved.slug}' is pinned to v${versionNumber} but the active published version is v${resolved.versionNumber}.`,
      });
    }
    // `ResolvedAgent.task` and `RealtimeAgentTask` are the SAME four literals, declared twice so
    // the lane needs no enum from the agent plane. Assigned directly rather than mapped: a fifth
    // task added to one and not the other must surface here as a compile error.
    return {
      slug: resolved.slug,
      task: resolved.task,
      outputSchema: resolved.compiledConfig?.outputSchema,
      parameters: resolved.compiledConfig?.parameters ?? null,
    };
  }

  /**
   * slug → task for every slug-form `core.agent` of a lane, resolved ONCE for the read-out.
   *
   * The read-out DESCRIBES; it never fails. An unresolvable slug is simply absent from the map,
   * which makes `realtimeCapabilityOf` report the same `generateDocument` the handler would fall
   * back to — describing a lane that does not exist would be the worse answer.
   */
  private async resolveLaneAgentTasks(lane: RealtimeLane, tenantId: string): Promise<Map<string, RealtimeAgentTask>> {
    const tasks = new Map<string, RealtimeAgentTask>();
    if (!this.agentResolver) return tasks;
    const slugs = new Set<string>();
    for (const stage of lane.stages) {
      for (const node of stage.nodes) {
        const slug = readAgentRef(node.config)?.slug;
        if (slug !== undefined) slugs.add(slug);
      }
    }
    for (const slug of slugs) {
      try {
        const view = await this.resolveRealtimeAgentView({ slug }, tenantId);
        if (view) tasks.set(slug, view.task);
      } catch (error) {
        this.logger.debug({
          message: 'Realtime capability read-out could not resolve a referenced agent — reporting the handler’s own fallback',
          tenantId,
          agentSlug: slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return tasks;
  }

  /** TASK-876 — the bound agent for a realtime `core.agent` node, or a throw the executor turns into a named degrade. */
  private async resolveRealtimeAgent(agentRef: { slug: string; versionNumber?: number }, tenantId: string): Promise<ResolvedTextGenerationSpec> {
    if (!this.textAgents) {
      throw new Error(
        `core.agent: agent '${agentRef.slug}' cannot be resolved — the TEXT_GENERATION agent resolver is not wired in this composition`,
      );
    }
    return this.textAgents.resolve({
      tenantId,
      agentSlug: agentRef.slug,
      ...(agentRef.versionNumber !== undefined ? { versionNumber: agentRef.versionNumber } : {}),
    });
  }

  /**
   * Resolve a realtime `core.agent` node's agent and its per-node overrides. (The node / workflow /
   * agent guardrail opt-out this used to fold is retired — every call is screened.)
   *
   * A legacy summary node carries no `agentRef` and keeps the assigned-agent path inside
   * `callText`.
   */
  private async resolveRealtimeTextAgent(
    input: { agentRef?: RealtimeAgentRef; config?: Readonly<Record<string, unknown>> },
    tenantId: string,
  ): Promise<{ spec: ResolvedTextGenerationSpec; overrides: NodeOverrides } | undefined> {
    // TASK-893 — a `core.agent` names its agent by SLUG or by TASK. Only the slug form pins an
    // agent; the task form is the code-built platform lane saying "the tenant's assigned
    // TEXT_GENERATION agent", which is exactly the `undefined` path `callText` already takes
    // through `resolveTextSelection`. Resolving it here would hard-code a slug the assignment
    // cascade owns.
    const { slug, versionNumber } = (input.agentRef ?? {}) as { slug?: string; versionNumber?: number };
    if (slug === undefined) return undefined;
    const spec = await this.resolveRealtimeAgent({ slug, ...(versionNumber !== undefined ? { versionNumber } : {}) }, tenantId);
    return { spec, overrides: nodeOverrides(input.config) };
  }

  /**
   * TASK-1000 — the clamped output budget for one live generation, plus the one log line that
   * makes a stale stored value visible instead of silently corrected.
   *
   * De-duplicated per `(declared, sections)` pair for the process lifetime: the condition is a
   * property of the agent row and its template, not of the flush, so one line per distinct
   * mis-sized pairing says everything a second thousand would. Without it the clamp would be an
   * invisible override of what a tenant admin reads on the agent — which is exactly the kind of
   * quiet disagreement between the console and the runtime that this ticket is about.
   */
  private liveOutputBudget(generation: { maxTokens?: unknown }, compiled: CompiledDocumentTemplate, isRepairAttempt = false): number {
    const declared = numberOrUndefined(generation.maxTokens);
    const sections = compiled.checklist.length;
    const ceiling = this.realtimeBudgets.textMaxTokens;
    const base = resolveOutputBudget(declared, sections, ceiling);
    const budget = isRepairAttempt ? repairOutputBudget(base, ceiling) : base;
    if (declared !== undefined && base > declared) {
      const seen = `${declared}:${sections}`;
      if (!this.budgetFloorReported.has(seen)) {
        this.budgetFloorReported.add(seen);
        this.logger.warn({
          message: 'Live-summary output budget raised to the template floor — the agent declares less than its note shape needs',
          declaredMaxTokens: declared,
          sectionCount: sections,
          effectiveMaxTokens: base,
        });
      }
    }
    return budget;
  }

  /**
   * TASK-1000 OD-5 — shrink the next flush's delta window after an output truncation.
   *
   * Doubling the divisor rather than subtracting a fixed amount: the overrun is unknown (the
   * engine reports only that it stopped, not by how much it was short), so the retry sequence
   * converges in log steps instead of creeping down one flush at a time while the clinician
   * watches a stale note.
   */
  private shrinkDelta(session: LiveSession): void {
    const next = Math.min(session.deltaShrinkFactor * 2, LIVE_DELTA_MAX_SHRINK);
    if (next === session.deltaShrinkFactor) return;
    session.deltaShrinkFactor = next;
    this.logger.warn({
      message: 'Live summary output truncated — shrinking the next transcript delta window',
      consultationId: session.consultationId,
      deltaShrinkFactor: next,
    });
  }

  /**
   * Run the graph lane's generation, shrinking the delta if it truncates.
   *
   * The graph path needs this seam because the executor CATCHES a thrown capability and turns it
   * into a degraded node outcome, so the error never reaches the flush's own `catch`. Shrinking
   * at the closure boundary is what keeps the two engines' recovery behaviour identical.
   */
  private async withDeltaShrinkOnTruncation<T>(session: LiveSession, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof TruncatedGenerationError) this.shrinkDelta(session);
      throw error;
    }
  }

  private async callText(
    promptParts: LivePromptParts,
    tenantId: string,
    signal?: AbortSignal,
    corrective?: string,
    agent?: FrozenLiveAgentSnapshot,
    // the session's FROZEN compiled template. Defaulted to the
    // platform shape so non-DI/positional test fixtures keep their arity.
    compiled: CompiledDocumentTemplate = PLATFORM_TEMPLATE.compiled,
    // TASK-876 — a `core.agent` node's RESOLVED agent (primary + ordered fallback chain) and the
    // node's own `overrides`. Trailing and optional, so every legacy-flush caller keeps its
    // arity and generates on the tenant's ASSIGNED agent instead.
    textAgent?: { spec: ResolvedTextGenerationSpec; overrides: NodeOverrides },
    // TASK-890 §3.13 — attribution for the usage row this call now records. Trailing and
    // optional so every positional fixture keeps its arity.
    consultationId?: string | null,
    // TASK-943 — the run's `trigger` root, so an agent's `{ path: 'trigger.context.*' }` bindings
    // resolve instead of degrading the node. Trailing + optional, same reason as above.
    trigger?: Readonly<Record<string, unknown>> | null,
    // TASK-1000 — true on the ONE corrective retry, which then generates under the DOUBLED
    // budget. A boolean rather than a number because only this method can resolve the base
    // budget (it owns `generation` and the compiled template); a call site that passed an
    // absolute value would have to duplicate that resolution and could drift from it.
    // Trailing + optional, so every existing caller keeps its arity and its budget.
    isRepairAttempt?: boolean,
  ): Promise<{ text: string; stats: LiveSummaryStatsDto | null; structured: boolean }> {
    // TASK-1059 C-0 — the context judge refused this flush's context, or could not judge it: the
    // document is not generated, and the node degrades through the path a TEXT refusal takes.
    const contextBlock = consultationId ? this.sessions.get(consultationId)?.guardrailTurn?.contextBlock : undefined;
    if (contextBlock) throw contextBlock;
    if (textAgent) {
      // The candidates this call may run, in order: the primary, then — only when the tenant's
      // per-agent HA toggle is ON (owner decision #4, default ON) — the resolved chain: the
      // explicit fallback agent or the agent's own model chain, then the tenant's and the
      // platform's task default (TASK-1150, each candidate with its own locality stamp).
      const candidates = [textAgent.spec.primary, ...(textAgent.spec.fallback.autoSwitch ? textAgent.spec.fallback.chain : [])];
      let lastError: unknown;
      const startedAt = Date.now();
      const budget = textAgent.spec.fallback.retry?.live;
      let budgetSpent = false;
      for (const candidate of candidates) {
        // TASK-1150 AC-23 — the live budget gates STARTING the next candidate; the first always runs.
        if (candidate !== candidates[0] && !chainBudgetAllows(budget, startedAt)) {
          this.logger.warn({
            message: 'Live TEXT chain stopped: the time limit for starting attempts is spent',
            code: INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE,
            tenantId,
            budgetMs: budget?.totalBudgetMs,
            nextKind: candidate.kind,
          });
          budgetSpent = true;
          break;
        }
        try {
          return await this.callTextCandidate(
            promptParts,
            tenantId,
            candidate,
            textAgent.overrides,
            compiled,
            signal,
            corrective,
            consultationId,
            trigger,
            isRepairAttempt,
          );
        } catch (error) {
          lastError = error;
          // TASK-890 §3.2 — a prompt that does not render is not a provider outage either: every
          // candidate would fail identically, so the node degrades here with the path named.
          if (error instanceof LivePromptUnresolvedError) throw error;
          // An aborted flush is not a provider outage — nothing to switch to.
          if (signal?.aborted || candidate === candidates[candidates.length - 1]) break;
          this.logger.warn({
            message: 'Live TEXT call failed on the bound agent — switching to the next resolved fallback (autoSwitch on)',
            tenantId,
            agentSlug: candidate.agent.slug,
            kind: candidate.kind,
            provider: candidate.provider,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      // TASK-1169 AC-23 — every candidate lost and the platform default was left out by the tenant's switch:
      // the flush is told that, not the last candidate's generic failure. A budget stop or an abort is neither.
      if (textAgent.spec.fallback.platformDefaultsOff && !budgetSpent && !signal?.aborted) {
        this.logger.warn({
          message: 'Live TEXT chain exhausted with the platform default left out',
          code: PLATFORM_DEFAULTS_OFF,
          reason: PLATFORM_DEFAULTS_OFF_REASON,
          tenantId,
          taskKey: 'text.generation',
        });
        throw new PlatformDefaultsOffException('text.generation', textAgent.spec.primary.agent.slug, lastError);
      }
      throw lastError;
    }

    // TEXT is a stateless gateway with no model default. Since TASK-876 the tenant's ASSIGNED
    // TEXT_GENERATION agent (`department → tenant → SYSTEM`) selects the model, through the ONE
    // fail-closed seam every TS text caller shares (`resolveTextSelection`).
    //
    // TASK-891 — `live` is a SELECTOR again, not merely the `task_key` telemetry this comment
    // used to claim: it rides the cascade as the reserved `phase:live` assignment tag, so a
    // tenant can assign a distinct live-tier agent beside its finalize one. That is the whole
    // point of the split — one agent holds one reasoning posture, and the realtime note needs
    // the opposite of what the finalize synthesis wants.
    //
    // `generation` is that agent's authored `parameters.generation`, carried out of the seam so
    // its reasoning posture can ride the `extra` ride-along below. Without it the live agent was
    // selected and inert. Only the posture is read here: the token budget stays this lane's own
    // (`this.realtimeBudgets.textMaxTokens`), as it was before the split.
    // `resolveTextSelection` is the ONLY source of provider/model: selection belongs
    // to the tenant's assigned TEXT_GENERATION agent (TASK-876), never to an env
    // default. An unwired resolver leaves both undefined and TEXT applies its own
    // default — it must not silently fall back to a pinned engine (TASK-940).
    // TASK-1150 (AC-20) — the selected model, then the rest of the chain. An attempt builds its own body:
    // each candidate has its own provider, credential and locality.
    return this.onLiveTextSelection<{ text: string; stats: LiveSummaryStatsDto | null; structured: boolean }>(tenantId, signal, async (selection) => {
      const provider = selection?.provider;
      // `response_format: json_schema` makes json-schema-capable providers return a
      // deterministic sectioned object (parsed by parseDocumentJson); ollama ignores it so we
      // omit it there and fall back to the prose regex parse (P0-C).
      const includeResponseFormat = (provider ?? '').toLowerCase() !== 'ollama';
      // the bounded auto-repair retry appends the corrective
      // instruction AFTER the stable prompt so the prefix-cache-friendly lead-in
      // (Phase 4D.1) stays byte-identical between the original and repair calls.
      // The frozen snapshot's system prompt (identical to the exported constant whenever no agent
      // binding customized it — the paired sha256 guards prove the constant and the seeded SYSTEM
      // default carry the same bytes), composed through the ONE composer. It is the session's frozen
      // text, rendered over an empty scope: a placeholder in it cannot resolve here, and refusing
      // by name beats sending a literal `{{…}}` to the model.
      const composed = composeLivePromptParts(
        { source: 'inline', content: agent?.systemPrompt ?? LIVE_DOCUMENT_SYSTEM_PROMPT },
        buildPromptScope({}),
        'live:assigned-agent',
        promptParts,
        corrective,
      );
      const payload = {
        prompt: composed.user,
        system_prompt: composed.system,
        provider,
        model: selection?.model,
        max_tokens: this.realtimeBudgets.textMaxTokens,
        stream: false as const,
        // the strict schema COMPILED from the session's pinned template
        // shape, not a frozen literal. This is the whole of "the template IS the
        // schema": an optional section arrives here as a nullable property, so a
        // model that was never told about an examination can say so (D-21) instead
        // of being forbidden to emit anything but a string.
        response_format: includeResponseFormat ? compiled.responseFormat : undefined,
        ...providerOverridesBody(selection ?? {}),
      };
      const stats = await this.postTextGenerate(
        payload,
        tenantId,
        signal,
        consultationId,
        {
          deploymentKind: selection?.deploymentKind ?? null,
          systemGovernance: liveSystemGovernance(composed, composed.parts, corrective, tenantId),
          agentSlug: selection?.agentSlug ?? null,
          ...(selection?.candidateKind ? { candidateKind: selection.candidateKind } : {}),
        },
        selection?.generation,
      );
      // Stamp WHICH routing task served this flush (`text.live`, never `text.finalize` — this
      // method is the live tier exclusively). TEXT itself has no notion of this key; it only
      // echoes back the provider/model it actually ran, so the tier provenance is stamped here.
      return {
        text: stats.text,
        // `selection_source` is additive telemetry: `assigned-agent` = the tenant's ASSIGNED
        // TEXT_GENERATION agent chose this model per flush (vs `agent` / `agent-fallback` for a
        // `core.agent` node that named its own). It read `task-default` until TASK-876, which was
        // the name of the retired `AiTaskDefault` tier and no longer describes anything.
        stats: stats.stats
          ? { ...stats.stats, task_key: 'text.live', selection_source: selection?.candidateKind ? 'agent-fallback' : 'assigned-agent' }
          : null,
        structured: includeResponseFormat,
      };
    });
  }

  /**
   * TASK-1150 (AC-20, AC-27) — run one live hop on the tenant's assigned selection, then down the
   * chain under the LIVE budget if it fails. `null` when no resolver is wired: TEXT applies its own
   * default, with no chain to walk. When every candidate loses, the selected model's failure stands.
   */
  private async onLiveTextSelection<T>(
    tenantId: string,
    signal: AbortSignal | undefined,
    attempt: (selection: TextSelection | null) => Promise<T>,
  ): Promise<T> {
    if (!this.harnessPolicyService) return attempt(null);
    const selection = await this.harnessPolicyService.resolveTextSelection(tenantId, 'live');
    const startedAtMs = Date.now();
    // A context refusal is about THIS model's window, and arrives wrapped: another model may have room.
    const mayWalk = (error: unknown) =>
      mayWalkPastTextFailure(error instanceof LiveContextWindowError ? (error as { cause?: unknown }).cause : error, signal);
    try {
      return await attempt(selection);
    } catch (primaryError) {
      if (!mayWalk(primaryError)) throw primaryError;
      const served = await walkTextFallbacks({
        failed: selection,
        walk: await this.harnessPolicyService.resolveTextFallbackWalk(tenantId, 'live'),
        tenantId,
        startedAtMs,
        lane: 'live',
        logger: this.logger,
        attempt,
        mayContinue: mayWalk,
      });
      if (served) return served.value;
      throw primaryError;
    }
  }

  /**
   * TASK-876 — ONE TEXT call on ONE resolved candidate of a bound agent: the candidate's
   * provider-native model, its resolved instruction interpolated with the agent's own
   * variables and the node's `overrides.promptVariables` (node wins), and its generation
   * hyper-parameters with the node's `overrides.generation` layered on top. The response
   * format stays the session's compiled DOCUMENT schema — on this lane the agent writes the
   * running note, so the document shape, not the agent's `responseFormat`, is the contract.
   */
  private async callTextCandidate(
    promptParts: LivePromptParts,
    tenantId: string,
    candidate: ResolvedTextCandidate,
    overrides: NodeOverrides,
    compiled: CompiledDocumentTemplate,
    signal?: AbortSignal,
    corrective?: string,
    consultationId?: string | null,
    // TASK-943 — the run's `trigger` root, so an agent's `{ path: 'trigger.context.*' }` bindings
    // resolve. Trailing + optional so every positional fixture keeps its arity; ABSENT ⇒ the
    // pre-943 behaviour (no trigger root), which is correct for a caller that genuinely has none.
    trigger?: Readonly<Record<string, unknown>> | null,
    // TASK-1000 — true on the ONE corrective retry; see `callText`'s own parameter.
    isRepairAttempt?: boolean,
  ): Promise<{ text: string; stats: LiveSummaryStatsDto | null; structured: boolean }> {
    const includeResponseFormat = candidate.provider.toLowerCase() !== 'ollama';
    const generation = { ...asRecord(candidate.parameters.generation), ...overrides.generation };
    const instruction = asRecord(candidate.instruction);
    const bindings = livePromptBindings(instruction, overrides, candidate.resolvedPrompt);
    // TASK-947 §4.1 — ONE render seam for all three instruction forms. A candidate with no
    // instruction body at all serves `LIVE_DOCUMENT_SYSTEM_PROMPT`, the pre-947 case.
    const promptSource = liveCandidatePromptSource(candidate.resolvedPrompt, instruction);
    const composed = composeLiveMessages(
      promptSource ?? { source: 'inline', content: LIVE_DOCUMENT_SYSTEM_PROMPT },
      bindings,
      candidate.agent.slug,
      promptParts,
      corrective,
      trigger,
      candidate.contextSchema,
    );
    if (composed.excluded.length > 0) {
      // OD-11 — KEY + REASON only. A `when` and a fragment body are authored clinical text; the
      // point of naming the exclusions at all is that an author can tell "the branch was false"
      // from "the branch could not be read", and both fit in the reason.
      this.logger.debug({
        message: 'core.agent: prompt fragments excluded from this generation',
        agentSlug: candidate.agent.slug,
        excluded: composed.excluded.map(({ key, reason }) => ({ key, reason })),
      });
    }
    // Selected KEYS, and only for a composite: a single-body agent has no fragments to report, and
    // `[]` there would read as "every fragment was excluded".
    const promptFragments = promptSource?.source === 'composite' ? [...composed.selected] : null;
    // TASK-876 — the RESOLVED candidate's own credential is authoritative for this request.
    // Without it `postTextGenerate`'s enrichment recomputes `provider_overrides` from the CLS
    // tenant, so a call served by the SYSTEM platform default would be forwarded with the
    // TENANT's key and metered `funding: 'tenant'` — the opposite of the tier that actually
    // served, and of `candidate.fundingTier` stamped on the stats one block below.
    const { provider: _overrideProvider, ...overrideEntry } = candidate.providerOverride ?? {};
    const frequencyPenalty = numberOrUndefined(generation.frequencyPenalty);
    const presencePenalty = numberOrUndefined(generation.presencePenalty);
    const payload = {
      prompt: composed.user,
      system_prompt: composed.system,
      provider: candidate.provider,
      model: candidate.model,
      temperature: numberOrUndefined(generation.temperature),
      // TASK-1000 — a CLAMP, not a `??`.
      //
      // This read used to be `agent.maxTokens ?? this.realtimeBudgets.textMaxTokens`, which made
      // a field documented as a "ceiling" behave as a default that any agent could replace. Every
      // `arcaai-*-summary-*` agent declares 2048, so the platform's 8192 never applied and a
      // 14-section note was generated under a budget it could not fit. The budget is now bounded
      // by the template the flush is actually filling — see `output-budget.ts`.
      max_tokens: this.liveOutputBudget(generation, compiled, isRepairAttempt === true),
      top_p: numberOrUndefined(generation.topP),
      // TASK-1001 OD-10 — decode-time repetition pressure, on the same precedence as `top_p` (node
      // `overrides.generation` over the agent's own). Spread only when authored: an ABSENT key is
      // what lets TEXT apply the platform default (`text.generation.*Penalty`) instead.
      ...(frequencyPenalty !== undefined ? { frequency_penalty: frequencyPenalty } : {}),
      ...(presencePenalty !== undefined ? { presence_penalty: presencePenalty } : {}),
      stream: false as const,
      response_format: includeResponseFormat ? compiled.responseFormat : undefined,
      ...(candidate.providerOverride ? { provider_overrides: { [candidate.provider]: overrideEntry } } : {}),
      // TASK-1050 W2g — the agent that serves this call, for the guardrail evaluation record.
      agent_slug: candidate.agent.slug,
    };
    // TASK-891 C2 — `generation` already carries the node's `overrides.generation` layered
    // over the agent's own, so the reasoning posture follows the same precedence every other
    // hyper-parameter on this call does.
    // Each candidate states ITS OWN row's locality, and the run's open context feeds `known_phi`.
    const triggerContext =
      trigger && typeof trigger.context === 'object' && trigger.context !== null && !Array.isArray(trigger.context)
        ? (trigger.context as Record<string, unknown>)
        : null;
    const result = await this.postTextGenerate(
      payload,
      tenantId,
      signal,
      consultationId,
      {
        deploymentKind: candidate.deploymentKind ?? null,
        context: triggerContext,
        agentNode: true,
        systemGovernance: liveSystemGovernance(composed, composed.parts, corrective, tenantId),
        agentSlug: candidate.agent.slug,
        candidateKind: candidate.kind,
      },
      generation,
    );
    return {
      text: result.text,
      stats: result.stats
        ? {
            ...result.stats,
            task_key: 'text.live',
            selection_source: candidate.kind === 'primary' ? 'agent' : 'agent-fallback',
            agent_slug: candidate.agent.slug,
            funding_tier: candidate.fundingTier,
            prompt_fragments: promptFragments,
          }
        : null,
      structured: includeResponseFormat,
    };
  }

  /**
   * TASK-890 §3.13 — the LLM quota precheck every generation on this lane now makes.
   *
   * No increment: a generation's token count is unknowable before the model answers, so this is
   * the "is this tenant over its ceiling AT ALL" shape `summary.service.ts` documents. A 429
   * from here propagates — a consultation that has exhausted its plan must be told, not served
   * silently and billed later. Absent service ⇒ no gate, exactly as before.
   */
  private async assertLlmQuota(tenantId: string): Promise<void> {
    await this.entitlements?.assertMeterQuota(tenantId, 'monthlyLlmTokens');
  }

  /**
   * TASK-890 §3.13 — record ONE `generate.live` row for a completed TEXT call on this lane.
   *
   * `trigger: 'CONSULTATION'` is the dimension that separates this lane's spend from a prompt
   * bench's or a workflow run's. Best-effort by contract: the model already ran and the
   * clinician is waiting for the note, so a ledger outage is logged and swallowed — "not
   * metered" is recoverable from the provider's own usage API, a failed flush is not. TEXT
   * reporting no `usage_detail` records NOTHING rather than a row saying nothing happened.
   *
   * TASK-999 (D-2(c)) — the operation is `generate.live`, not `generate`.
   *
   * Every caller of this method is on the LIVE lane: the running-note flush and its bounded
   * JSON repair (`postTextGenerate`), the grammar pass and the important-findings pass. The
   * FINAL summary is emitted from `summary.service.ts` and keeps `generate` — that string is
   * not touched here. Before the split both wrote `generate` with no `sessionId`, so a
   * partial summary and a final one were indistinguishable in the ledger and the telemetry
   * pane could only read live-flush stats from `AgentTrajectoryStep`, which is pruned nightly.
   *
   * `sessionId` is read SYNCHRONOUSLY, before the fire-and-forget chain below: the session is
   * alive at the moment TEXT answers, and may be torn down before the swallowed chain runs.
   * It is the session's `trajectorySessionId` — the SAME id every `AgentTrajectoryStep` of
   * this session carries — so a ledger row and a trajectory step for one flush join on it.
   */
  private recordLlmUsage(tenantId: string, data: unknown, consultationId?: string | null, agentNode?: boolean, candidateKind?: string): void {
    if (!this.usageLedger) return;
    const usage = parseTextUsageDetail((data as { usage_detail?: unknown } | null)?.usage_detail);
    if (!usage) return;
    const ledger = this.usageLedger;
    const sessionId = consultationId ? (this.sessions.get(consultationId)?.trajectorySessionId ?? null) : null;
    // A `core.agent` node stamps the screening DISPOSITION beside the trigger. Since the opt-out and
    // the platform kill switch were retired every call is screened, so it is always `screened`.
    // A legacy flush stamps no key, exactly as before.
    // TASK-959 — the device resolution and the batch build BOTH moved inside this chain. The
    // device decides the compute UNIT, is resolved from configuration keyed by the provider that
    // actually served, and that read is asynchronous — while `recordLlmUsage` is fire-and-forget
    // by contract, because the note is already on its way to the clinician. So the build joins
    // the same swallowed chain: a resolver or ledger outage costs a row, never a note.
    const record = async (): Promise<void> => {
      const pair = buildLlmUsageBatches({
        usage,
        tenantId,
        operation: 'generate.live',
        consultationId: consultationId ?? null,
        device: await this.llmDevice(tenantId, usage),
      });
      // TASK-1150 AC-28 — which candidate answered. Absent on the primary, as it always was.
      const leg = candidateKind && candidateKind !== 'primary' ? usageLegOfCandidate(candidateKind) : undefined;
      const attributes = { trigger: 'CONSULTATION' as const, ...(agentNode ? { guardrail: 'screened' as const } : {}), ...(leg ? { leg } : {}) };
      for (const input of usageBatches(pair, attributes, sessionId)) {
        await ledger.recordUsage(input);
      }
    };
    void record().catch((error: unknown) => {
      this.logger.warn({
        message: 'Live TEXT generation was not metered (the note was still produced)',
        tenantId,
        consultationId: consultationId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  /**
   * Which device this generation's seconds were spent on — `null` when this lane has no business
   * naming one (TASK-959 §3.1).
   *
   * A CLOUD or BYOK call is not the vendor's hardware: those seconds are the platform's own CPU
   * spent CALLING the vendor, which the appender meters as `cpu` whatever is passed. The provider
   * comes off TEXT's OWN usage block — the engine that actually served, which on this lane may be
   * a fallback candidate rather than the primary the resolver picked.
   *
   * Never raises: an unresolvable device costs a compute row, and losing the whole batch — tokens
   * included — to protect a device label is the expensive direction to be wrong in.
   */
  private async llmDevice(tenantId: string, usage: TextUsageDetail): Promise<ComputeDevice | null> {
    const provider = toLedgerProvider(usage.textProvider);
    if (resolveDeployment(provider, usage.byok) !== AiDeploymentKind.SELF_HOSTED) return null;
    try {
      return (await this.computeDevice?.resolve(tenantId, provider)) ?? null;
    } catch (error) {
      this.logger.warn({
        message: 'Compute device unresolved; metering this live generation without a compute row',
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** The shared gateway→TEXT hop the two live generation paths make: enrichment, auth, tenant header, one POST. */
  private async postTextGenerate(
    payload: { provider?: string; model?: string; [key: string]: unknown },
    tenantId: string,
    signal?: AbortSignal,
    consultationId?: string | null,
    // The egress hints for this hop: the serving row's `deploymentKind`, the run's open context
    // (for `known_phi`), and whether a `core.agent` node made it (stamps the usage disposition).
    // TASK-1047 FC-4 — `systemGovernance`: the composer's governance of `payload.system_prompt`.
    egress?: {
      deploymentKind?: string | null;
      context?: Record<string, unknown> | null;
      agentNode?: boolean;
      /** TASK-1150 AC-28 — which candidate of the chain this call is. */
      candidateKind?: string;
      systemGovernance?: SystemGovernanceHint;
      // TASK-1050 — the agent that serves this call, for the guardrail evaluation's `agent_slug`.
      agentSlug?: string | null;
    },
    // TASK-891 C2 — the RESOLVED agent's `parameters.generation`, when this hop is made on
    // behalf of one. Its `reasoning` block becomes the `extra` ride-along. Absent on the
    // non-agent paths, where there is no agent to have an opinion.
    generation?: unknown,
  ): Promise<{ text: string; stats: LiveSummaryStatsDto | null }> {
    // TASK-1181 — every caller of this hop writes the RUNNING NOTE (the note turn and its JSON repair),
    // so TEXT's output-language guard enforces the session's resolved platform output language — the
    // same tag the operating frame states, whether or not a tenant policy fragment owns the prompt's
    // statement. The grammar and findings passes post through `postLiveDataCall`, never here.
    const noteSession = consultationId ? this.sessions.get(consultationId) : undefined;
    payload.output_language = noteOutputLanguageField(
      noteSession ? await this.sessionPlatformOutputLanguage(noteSession) : await this.resolvePlatformOutputLanguage(tenantId),
    );
    // fold in the caller tenant's resolved provider credential
    // (`provider_overrides`) through the ONE shared implementation. Not
    // hand-rolled here: the resolver cascades tenant → SYSTEM and each entry's
    // `funding` label rides along, so TEXT meters platform-funded generation as
    // CLOUD rather than as this tenant's own BYOK. Fail-open by contract — a
    // resolver error injects nothing and the call proceeds, while a POLICY
    // refusal (tenant veto / missing entitlement) still throws so the outage is
    // attributable instead of surfacing as TEXT's unattributable 503.
    // layer the resolved agent's engine ride-alongs (TASK-891 C2: the reasoning posture of
    // `parameters.generation.reasoning`, sent as `extra.reasoning_effort` and forwarded by
    // TEXT as `extra_body`) BEFORE the credential fold, exactly as the TEXT proxy does.
    // Caller-set fields win; an agent with no opinion injects nothing.
    await this.textRequestEnrichment?.applyTextRuntimeProfile(payload, generation);
    await this.textRequestEnrichment?.applyTenantProviderOverrides(payload, {
      deploymentKind: egress?.deploymentKind ?? null,
      consultationId: consultationId ?? null,
      context: egress?.context ?? null,
      phase: 'live',
      systemGovernance: egress?.systemGovernance ?? null,
      agentSlug: egress?.agentSlug ?? null,
      candidateKind: egress?.candidateKind ?? null,
    });
    // The gateway→TEXT hop is shared-secret authenticated (`X-Service-Token`).
    // This call omitted it, so wherever TEXT actually enforces a token — i.e.
    // every environment where the internal token is non-empty — the live loop
    // was rejected with `invalid_or_missing_token` and the flush degraded to an
    // empty note. It "worked" only in dev, where an empty token
    // trips TEXT's bypass. Same resolution the sibling TEXT callers use
    // (`prompt-management.service.ts`, `dna-writing-style.processor.ts`); `??
    // ''` preserves the dev bypass when no secret is configured.
    // D-D: the ONE shared `INTERNAL_ACCESS_TOKEN` (the per-service `TEXT_SERVICE_TOKEN`
    // fallback was retired with its descriptor, TASK-888). `X-Tenant-Id` is MANDATORY — TEXT resolves the
    // tenant's BYOK provider/credential from it, and derives
    // `funding`/`cost_basis` from whichever tier supplied that credential, so a
    // dropped header mis-bills silently as well as mis-configuring the call. This is
    // the highest-volume internal hop in the platform (every live-doc flush).
    // TASK-890 §3.13 — the ceiling is checked BEFORE the upstream call, the units are recorded
    // from the upstream's own `usage_detail` AFTER it.
    await this.assertLlmQuota(tenantId);
    // The running note IS the PRE_SUMMARY snapshot's content, so this call's output updates that item
    // (`response_items`); its data regions are the flush's own (`region_items`, from the turn).
    const session = consultationId ? this.sessions.get(consultationId) : undefined;
    let response: { data: unknown };
    try {
      response = await this.postLiveText(payload, tenantId, consultationId, signal, undefined, session ? this.snapshotItemRefs(session) : []);
    } catch (error) {
      // TASK-1059 RC-6 — classify a context-window refusal HERE, the one place that knows both the
      // prompt it sent and the engine it sent it to.
      if (isContextWindowExceeded(error)) throw await this.contextWindowError(error, payload, tenantId);
      throw error;
    }
    // TASK-1050 finding D — this call's output IS the note: its notices may mark a snapshot created later.
    session?.guardrailTurn?.outputNotices?.push(...textResponseNotices(response.data));
    // TASK-1181 (OD-3) — a turn TEXT could not bring into the output language is kept (never dropped)
    // and flags the snapshot WARNED on its next write.
    if (session && textOutputLanguageStatus(response.data) === 'unresolved') session.outputLanguageUnresolved = true;
    this.recordLlmUsage(tenantId, response.data, consultationId, egress?.agentNode === true, egress?.candidateKind);
    return { text: mapTextGenerateResponse(response.data).summary, stats: this.parseGenerationStats(response.data) };
  }

  /**
   * TASK-1059 RC-6 — a `CONTEXT_WINDOW_EXCEEDED` named for what it was: `kv_exhausted` when the
   * prompt fits the configured context (the engine's SHARED KV cache ran out under concurrent slots),
   * `context_overflow` otherwise.
   *
   * The prompt's token count is unknown on a failed call (no usage came back), so its CHARACTER count
   * is handed over and `degradeCode` applies the 50 % margin rule (`KvBudgetHint`). The configured
   * context is LM Studio's governed `lmStudio.serving.contextLength`; a per-model
   * `_metadata.serving.contextLength` override is not consulted here (the live lane does not resolve
   * serving profiles). Any other provider has no platform-governed window, so it keeps
   * `context_overflow`. Never throws: a settings failure only loses the distinction.
   */
  private async contextWindowError(error: unknown, payload: Record<string, unknown>, tenantId: string): Promise<LiveContextWindowError> {
    const promptChars = String(payload.prompt ?? '').length + String(payload.system_prompt ?? '').length;
    let contextTokens: number | null = null;
    if (LM_STUDIO_PROVIDERS.has(String(payload.provider ?? '').toLowerCase()) && this.effectiveSettings) {
      try {
        const resolved = await this.effectiveSettings.resolveEffective(LM_STUDIO_CONTEXT_LENGTH_KEY, { tenantId });
        const parsed = Number(resolved.value);
        contextTokens = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      } catch {
        contextTokens = null;
      }
    }
    return new LiveContextWindowError(degradeCode(error, LIVE_DEGRADE_FALLBACK, { promptChars, contextTokens }), error);
  }

  /**
   * TASK-1050 W2g — the ONE gateway→TEXT `/generate` POST every live call makes.
   *
   * It adds what guardrail needs to attribute its decision (README §9.6 "Correlation", §9.7.4): the
   * `X-Hope-*` headers (consultation, the PRE_SUMMARY snapshot item once it exists, a run key when one
   * is known — the live lane has none before its trajectory step is written, so none is sent),
   * `region_items` (the context items behind each data region; the flush's own turn unless the caller
   * names its regions) and `response_items` (the item the output updates, when it updates one).
   *
   * It READS what TEXT answered: the notices of a 200, and the notice of a guardrail STOP (422 block /
   * 503 redaction hold), into the flush's turn — then re-throws, so every caller's existing failure
   * handling (keep the last good note, degrade the node) is unchanged.
   */
  private async postLiveText(
    payload: Record<string, unknown>,
    tenantId: string,
    consultationId: string | null | undefined,
    signal?: AbortSignal,
    regionItems?: LiveRegionItems,
    responseItems: readonly GuardrailEvaluationItemRef[] = [],
  ): Promise<{ data: unknown }> {
    const session = consultationId ? this.sessions.get(consultationId) : undefined;
    const turn = session?.guardrailTurn;
    const regions = regionItemsWire(regionItems ?? (turn ? await turn.regionItems : undefined));
    if (regions) payload.region_items = regions;
    if (responseItems.length > 0) payload.response_items = responseItems.map(({ itemId, itemVersion }) => ({ itemId, itemVersion }));
    const correlation = consultationId ? liveCorrelationHeaders({ consultationId, itemId: session?.snapshotId ?? null }) : {};
    const serviceToken = await resolveInternalAccessToken(this.secretsService, 'INTERNAL_ACCESS_TOKEN');
    const post = () =>
      this.httpService.axiosRef.post(`${this.textServiceUrl}/api/v1/generate`, payload, {
        timeout: this.textTimeoutMs,
        headers: internalServiceHeaders({
          serviceToken,
          tenantId,
          tenantlessReason: TENANTLESS.PLATFORM_OPERATOR,
          extra: { ...correlation, ...LIVE_LANE_HEADERS },
        }),
        signal,
      });
    // The flush this call belongs to — a retry is only worth making while it is still the current one.
    const generation = session?.generation;
    try {
      let response: { data: unknown };
      try {
        response = await post();
      } catch (error) {
        if (!isTextConcurrencyLimit(error)) throw error;
        // TEXT's provider queue was full for THIS request: a transient refusal, not a verdict. Re-post
        // the same payload ONCE after a short backoff — unless the flush was aborted or superseded in
        // the meantime, in which case its result would be dropped anyway. A second refusal fails the
        // call exactly as the first used to.
        await abortableDelay(this.textConcurrencyRetryMs, signal);
        const current = consultationId ? this.sessions.get(consultationId) : undefined;
        if (signal?.aborted || (session && (current !== session || session.generation !== generation))) throw error;
        this.logger.log({ message: 'Live TEXT call refused with CONCURRENCY_LIMIT — retrying once', consultationId });
        response = await post();
      }
      if (turn) turn.notices.push(...textResponseNotices(response.data));
      return response;
    } catch (error) {
      const found = textGuardrailStop(error);
      // TASK-1050 W2g round 3 — a redaction hold whose 503 carried no notice still needs one: built per
      // the frozen type under the redaction key, so the client sees it and the hold has a notice to cite.
      const stop: LiveGuardrailStop | null =
        found && !found.notice && found.reason === EGRESS_REDACTION_UNAVAILABLE_REASON && consultationId
          ? { ...found, notice: redactionUnavailableNotice({ noticeId: generateId(), consultationId, occurredAt: new Date().toISOString() }) }
          : found;
      if (stop && turn) {
        turn.stop ??= stop;
        if (stop.notice) turn.notices.push(stop.notice);
      }
      // TASK-1050 W2g round 3 — hand the BLOCKED notice to W2e's hold entry. The evaluation ingest
      // holds a 422 block too; the call is idempotent per notice id. A redaction hold has NO
      // evaluation behind it (guardrail's screen was down), so this call is the only way it is held.
      if (stop?.notice && consultationId) await this.enterLiveGuardrailHold(tenantId, consultationId, stop.notice);
      throw error;
    }
  }

  /**
   * TASK-1050 W2g round 3 — enter the consultation's guardrail hold through W2e's
   * `GuardrailHoldService.enterGuardrailHold` (idempotent per notice id, never throws, its own tenant
   * CLS). This lane never writes `processingReason` itself. Unwired ⇒ no hold is entered from here:
   * the evaluation ingest still holds a 422 block, and a redaction hold retries on each tick.
   */
  private async enterLiveGuardrailHold(tenantId: string, consultationId: string, notice: GuardrailNotice): Promise<void> {
    if (!this.guardrailHolds) return;
    try {
      const entered = await this.guardrailHolds.enterGuardrailHold(tenantId, consultationId, notice);
      if (entered)
        this.logger.log({ message: 'Live lane entered a guardrail hold', consultationId, noticeId: entered.noticeId, reason: entered.reason });
    } catch (error) {
      // swallow-ok: the service is documented never to throw; a failure must not mask the TEXT error re-thrown by the caller.
      this.logger.warn({
        message: 'Live lane could not enter the guardrail hold',
        consultationId,
        noticeId: notice.noticeId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1050 W2g — the PRE_SUMMARY snapshot item at its current version, when the session has one.
   * The CONTENT version (`currentVersionNumber`), which the evaluation ingest compares before marking —
   * never the OCC `_version`, which every write (the marker included) bumps.
   */
  private snapshotItemRefs(session: LiveSession): GuardrailEvaluationItemRef[] {
    if (!session.snapshotId) return [];
    const version = session.snapshotEntity?.currentVersionNumber;
    return [{ itemId: session.snapshotId, itemVersion: typeof version === 'number' ? version : 1 }];
  }

  /** TASK-1050 W2g — the flush's transcript-window items, for a side call whose data region is `transcript`. */
  private async transcriptRegionItems(consultationId: string | null | undefined): Promise<LiveRegionItems> {
    const turn = consultationId ? this.sessions.get(consultationId)?.guardrailTurn : undefined;
    const items = turn ? (await turn.regionItems)[LIVE_TRANSCRIPT_REGION_KEY] : undefined;
    return items ? { [LIVE_TRANSCRIPT_REGION_KEY]: items } : {};
  }

  /**
   * TASK-1050 W2g — is the consultation in a guardrail hold (`processingReason` GUARDRAIL_HOLD or
   * EGRESS_REDACTION_UNAVAILABLE)? Read fresh on every tick: the hold is entered by the gateway ingest
   * and resolved by the clinician, and this lane keeps no copy of it.
   *
   * Fails OPEN on a read error: a held consultation then meets TEXT again, which re-blocks (and the
   * notice is deduped) — a missed pause costs one call, a false pause would freeze the note.
   */
  private async isGuardrailHeld(session: LiveSession): Promise<boolean> {
    const repository = this.consultationRepository as unknown as { findFirst?: (props: unknown) => Promise<ConsultationEntity | null> } | undefined;
    if (typeof repository?.findFirst !== 'function') return false;
    try {
      const row = await repository.findFirst({ where: { id: session.consultationId, tenantId: session.tenantId } });
      return isGuardrailHoldReason(row?.processingReason ?? null);
    } catch {
      return false;
    }
  }

  /**
   * TASK-1050 W2g — the consultation's items the composer must leave out, decided by the SHARED W2e
   * predicate (`guardrailKeepFilter`: WITHHELD always, BLOCKED once its notice was resolved
   * `item_excluded`, read through W2e's resolved-notice lookup). One read of the flagged items
   * (usually none); the notice lookup only runs when there is something flagged to decide.
   *
   * Fails OPEN to "nothing excluded" on a read error: the blocked text then meets the guardrail again
   * and re-blocks; it never reaches a model unscreened.
   */
  private async resolveLiveExclusion(session: LiveSession): Promise<LiveExclusionSet> {
    const items = this.contextItemRepository;
    if (typeof items?.findAll !== 'function') return EMPTY_LIVE_EXCLUSION;
    try {
      const flagged = await items.findAll({
        filters: {
          tenantId: session.tenantId,
          consultationId: session.consultationId,
          guardrailStatus: { in: [GuardrailItemStatus.WITHHELD, GuardrailItemStatus.BLOCKED] },
        } as never,
      });
      if (!Array.isArray(flagged) || flagged.length === 0) return EMPTY_LIVE_EXCLUSION;
      const keep = await guardrailKeepFilter(this.guardrailNoticeRepository, session.tenantId, session.consultationId);
      return liveExclusionSet(
        flagged.map((item) => ({ id: item.id, guardrailStatus: item.guardrailStatus, segmentKey: item.segmentKey ?? null })),
        keep,
      );
    } catch (error) {
      this.logger.warn({
        message: 'Live guardrail exclusion unavailable — composing without it',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return EMPTY_LIVE_EXCLUSION;
    }
  }

  /**
   * TASK-1050 W2g — leave the excluded items out of this session's composer inputs: drop the notes,
   * blank the transcript parts of the excluded segments IN PLACE (index alignment with
   * `transcriptSegments` and the flush cursor is kept; an empty part contributes nothing). Only the
   * current STT session's segments can be matched — `segmentKey` is `<sttSessionId>:<utteranceIndex>`.
   * Returns whether anything changed.
   */
  private applyLiveExclusion(session: LiveSession, exclusion: LiveExclusionSet): boolean {
    let changed = false;
    if (exclusion.itemIds.size > 0) {
      const before = session.contextNotes.length;
      session.contextNotes = session.contextNotes.filter((note) => !exclusion.itemIds.has(note.contextItemId));
      changed = session.contextNotes.length !== before;
    }
    if (exclusion.segmentKeys.size > 0 && session.sessionId) {
      for (let i = 0; i < session.transcriptParts.length; i++) {
        const utteranceIndex = session.transcriptSegments[i]?.utteranceIndex;
        if (utteranceIndex === undefined || session.transcriptParts[i] === '') continue;
        // TASK-1100 L7b — a group member's segment is keyed by its own STT session.
        if (!exclusion.segmentKeys.has(`${segmentKeySessionId(session.sessionId, session.transcriptSegments[i])}:${utteranceIndex}`)) continue;
        session.transcriptParts[i] = '';
        changed = true;
      }
    }
    return changed;
  }

  /**
   * TASK-1050 W2g — `region_items` for one flush: the transcript window's TRANSCRIPT_SEGMENT items (by
   * `segmentKey`, for the utterances in `[from, to)`), the clinician notes' items, and the previous
   * note's snapshot item (F7: `current_note` is the lane's own PRE_SUMMARY item). Versions as read.
   * A segment the STT outbox has not persisted yet is simply not named. Never throws.
   */
  private async resolveRegionItems(session: LiveSession, from: number, to: number): Promise<Record<string, GuardrailEvaluationItemRef[]>> {
    const regions: Record<string, GuardrailEvaluationItemRef[]> = {};
    const snapshot = this.snapshotItemRefs(session);
    if (snapshot.length > 0) regions[LIVE_SELF_NOTE_REGION_KEY] = snapshot;
    const repository = this.contextItemRepository;
    if (typeof repository?.findAll !== 'function') return regions;

    const keys: string[] = [];
    if (session.sessionId) {
      for (let i = from; i < to; i++) {
        const utteranceIndex = session.transcriptSegments[i]?.utteranceIndex;
        if (utteranceIndex !== undefined && session.transcriptParts[i] !== '')
          keys.push(`${segmentKeySessionId(session.sessionId, session.transcriptSegments[i])}:${utteranceIndex}`);
      }
    }
    const noteIds = session.contextNotes.map((note) => note.contextItemId);
    if (keys.length === 0 && noteIds.length === 0) return regions;
    try {
      const rows = await repository.findAll({
        filters: {
          tenantId: session.tenantId,
          consultationId: session.consultationId,
          OR: [...(keys.length > 0 ? [{ segmentKey: { in: keys } }] : []), ...(noteIds.length > 0 ? [{ id: { in: noteIds } }] : [])],
        } as never,
      });
      // The CONTENT version the ingest marks against (`currentVersionNumber`), not the OCC `_version`.
      const ref = (row: ContextItemEntity): GuardrailEvaluationItemRef => ({
        itemId: row.id,
        itemVersion: typeof row.currentVersionNumber === 'number' ? row.currentVersionNumber : 1,
      });
      const bySegmentKey = new Map<string, ContextItemEntity>();
      const byId = new Map<string, ContextItemEntity>();
      for (const row of Array.isArray(rows) ? rows : []) {
        if (row.segmentKey) bySegmentKey.set(row.segmentKey, row);
        byId.set(row.id, row);
      }
      const transcript = keys.map((key) => bySegmentKey.get(key)).filter((row): row is ContextItemEntity => row !== undefined);
      if (transcript.length > 0) regions[LIVE_TRANSCRIPT_REGION_KEY] = transcript.map(ref);
      const notes = noteIds.map((id) => byId.get(id)).filter((row): row is ContextItemEntity => row !== undefined);
      if (notes.length > 0) regions[LIVE_CLINICIAN_NOTES_REGION_KEY] = notes.map(ref);
    } catch (error) {
      this.logger.warn({
        message: 'Live guardrail region items unavailable — the flush is screened without them',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return regions;
  }

  /**
   * TASK-1050 W2g — relay this flush's notices on the live-summary channel as `guardrail.notice` frames,
   * ONCE per `(consultation, checkId, itemId, policyVersion)` (README §9.7.3, OD-15): a repeat on a
   * later flush — the same window re-screened 20 s later — is not a new popup. The in-process set is
   * the fast path; a Redis set makes the dedupe survive a restart or an ownership handoff.
   * Records each relayed notice (PHI-free) for the snapshot's metadata. Returns how many were relayed.
   * Never throws.
   */
  private async relayGuardrailNotices(session: LiveSession, turn: LiveGuardrailTurn): Promise<number> {
    if (turn.notices.length === 0) return 0;
    const consultationId = session.consultationId;
    const seen = (session.relayedNoticeKeys ??= new Set<string>());
    const relayedIds = new Set<string>();
    let relayed = 0;
    for (const notice of turn.notices) {
      if (relayedIds.has(notice.noticeId)) continue;
      const fresh = noticeDedupeKeys(notice, consultationId).filter((key) => !seen.has(key));
      if (fresh.length === 0) continue;
      let isNew = false;
      for (const key of fresh) {
        seen.add(key);
        if (await this.claimNoticeKey(consultationId, key)) isNew = true;
      }
      if (!isNew) continue;
      relayedIds.add(notice.noticeId);
      const frame: LiveGuardrailNoticeFrame = { event: LIVE_GUARDRAIL_NOTICE_EVENT, consultationId, notice, updatedAt: new Date().toISOString() };
      await this.safeChannelPublish(this.channel(consultationId), JSON.stringify(frame));
      const log = (session.guardrailNoticeLog ??= []);
      log.push(liveNoticeRecord(notice));
      if (log.length > LIVE_NOTICE_LOG_MAX) log.splice(0, log.length - LIVE_NOTICE_LOG_MAX);
      relayed += 1;
      // PHI-safe: the notice's ids and keys only.
      this.logger.log({
        message: 'Live guardrail notice relayed',
        consultationId,
        noticeId: notice.noticeId,
        type: notice.type,
        messageKey: notice.messageKey,
      });
    }
    return relayed;
  }

  /** TASK-1050 W2g — claim one dedupe key across instances; a Redis failure falls back to the in-process set alone. */
  private async claimNoticeKey(consultationId: string, key: string): Promise<boolean> {
    const setKey = `live-doc:guardrail-notices:${consultationId}`;
    try {
      const added = await this.cacheService.sadd(setKey, key);
      await this.cacheService.expire(setKey, LIVE_NOTICE_DEDUPE_TTL_SEC);
      return added > 0;
    } catch {
      return true;
    }
  }

  /**
   * Lane R (R1) — PROPOSE spelling / medical-term / drug-name corrections over the RAW PARTIAL
   * transcript. Applies none of them.
   *
   * ## Why this exists in TypeScript when a Python engine already proposes corrections
   *
   * `interpreter.consultation_propose_corrections` is `lane: 'durable'` and, in both seeded
   * consultation graphs, is fed from `consultation.synthesize` — it reviews the FINISHED note at
   * the end of a run, not the transcript a clinician is watching grow. Lane membership is a
   * property of the node TYPE and the durable interpreter SKIPS realtime nodes, so one type
   * cannot serve both cadences.
   *
   * What is NOT duplicated is the ENGINE: `apps/text` is the engine, and this is a thin caller of
   * it exactly as `callText` is for the running note. What IS duplicated, deliberately, is the
   * VERIFICATION below — a proposal whose span does not match its own `original` must be dropped
   * at every producer, because accepting it in a one-click UI would splice a replacement over the
   * wrong characters. That is a patient-safety invariant, and defence in depth is the correct
   * treatment for one.
   *
   * The system prompt is NOT a literal here. It comes from the node's own `promptTemplateId`
   * binding, and an unbound / unapproved / unresolvable template THROWS so the executor degrades
   * the node with a named reason — a governed prompt that silently becomes an in-code default is
   * exactly the hardcoded-configuration failure `00-project-context.md` forbids.
   */
  private async proposeCorrections(
    input: { sourceText: string; entities: LiveSummaryEntityDto[]; tenantId: string; config: Readonly<Record<string, unknown>> },
    consultationId: string,
    signal?: AbortSignal,
  ): Promise<{ proposals: HarnessLiveAssistProposalDto[]; textSha256: string; rejectedProposals: number }> {
    const { sourceText, entities, tenantId, config } = input;
    const textSha256 = createHash('sha256').update(sourceText, 'utf8').digest('hex');

    const systemPrompt = await this.resolveCorrectionPrompt(config);

    // TASK-1049 F3 (TASK-1050 W2g) — the transcript is DATA. It used to BE the prompt (a bare JSON
    // string), which TEXT screens as a blocking INSTRUCTION region on every call; it now travels as
    // the `transcript` EXTERNAL_DATA block, carrying the SAME JSON the node's prompt was written
    // against, and the node's governed prompt is the TEMPLATE body of a composed, governed system.
    const composed = composeLiveDataCall({
      tenantId,
      templateRef: `live:correction:${String(input.config.promptTemplateId ?? '')}`,
      instruction: systemPrompt,
      instructionLabel: 'correction',
      blocks: [
        {
          key: LIVE_TRANSCRIPT_REGION_KEY,
          label: 'Transcript and detected entities (JSON)',
          // The entity spans are DETECTOR HINTS: they tell the model where a clinical term was found
          // so it proposes over those spans rather than over ordinary prose.
          content: JSON.stringify({ text: sourceText, entities: entities.map((e) => ({ start: e.start, end: e.end, text: e.text, type: e.type })) }),
        },
      ],
    });
    const { response, provider, model } = await this.postLiveDataCall(
      composed,
      tenantId,
      signal,
      consultationId,
      await this.transcriptRegionItems(consultationId),
      consultationId,
    );

    const { proposals, rejectedProposals } = verifyCorrectionProposals(mapTextGenerateResponse(response.data).summary, sourceText, {
      provider,
      model,
    });

    // Publish onto the EXISTING clinician-assist plane. Best-effort by contract, like every
    // sibling publish path: a feed outage must not fail the flush.
    if (this.liveAssist && proposals.length > 0) {
      await this.liveAssist.publishAssist(consultationId, {
        tenantId,
        kind: 'corrections',
        nodeType: 'agent.grammar',
        provider,
        model,
        corrections: { proposals, applied: false, appliedCount: 0, rejectedProposals, textSha256 },
      });
    }

    return { proposals, textSha256, rejectedProposals };
  }

  /**
   * TASK-1150 — one data-call hop (the grammar and findings passes) on the assigned selection and its
   * chain. Same LIVE tier the running note uses, and fail-CLOSED the same way: provider/model selection
   * is never substituted with an env default (TASK-876). And the same agent's `generation`, so this hop
   * obeys the reasoning posture the note obeys (TASK-891): it shares the flush's budget, and a posture
   * honoured on one of the three live hops buys back a fraction of the saving. Answers with the pair
   * that actually served.
   */
  private postLiveDataCall(
    composed: Pick<ReturnType<typeof composeLiveDataCall>, 'prompt' | 'system' | 'systemGovernance'>,
    tenantId: string,
    signal: AbortSignal | undefined,
    consultationId: string | null | undefined,
    regionItems: LiveRegionItems | undefined,
    usageConsultationId: string | null | undefined,
  ): Promise<{ response: { data: unknown }; provider: string | undefined; model: string | undefined }> {
    return this.onLiveTextSelection(tenantId, signal, async (selection) => {
      const payload = {
        prompt: composed.prompt,
        system_prompt: composed.system,
        provider: selection?.provider,
        model: selection?.model,
        max_tokens: this.realtimeBudgets.textMaxTokens,
        stream: false as const,
        ...providerOverridesBody(selection ?? {}),
      };
      // layer the SELECTED agent's engine ride-alongs (its reasoning posture, as
      // `extra.reasoning_effort`) BEFORE the credential fold, exactly as the TEXT proxy does.
      // Caller-set fields win; an agent with no opinion injects nothing.
      await this.textRequestEnrichment?.applyTextRuntimeProfile(payload as { provider?: string; model?: string }, selection?.generation);
      await this.textRequestEnrichment?.applyTenantProviderOverrides(payload as { provider?: string }, {
        deploymentKind: selection?.deploymentKind ?? null,
        // TASK-1050 — the consultation (known PHI + the composed-prompt record) and the serving agent.
        consultationId: consultationId ?? null,
        phase: 'live',
        systemGovernance: composed.systemGovernance,
        agentSlug: selection?.agentSlug ?? null,
        candidateKind: selection?.candidateKind ?? null,
      });
      // TASK-890 §3.13 — this pass is a generation like any other: gated and counted.
      await this.assertLlmQuota(tenantId);
      const response = await this.postLiveText(payload, tenantId, consultationId, signal, regionItems);
      this.recordLlmUsage(tenantId, response.data, usageConsultationId, false, selection?.candidateKind);
      return { response, provider: selection?.provider, model: selection?.model };
    });
  }

  /**
   * Resolve the correction system prompt from the NODE's `promptTemplateId` binding.
   *
   * Throws rather than defaulting. The executor turns the throw into a `degraded` outcome with a
   * typed event, so an unconfigured grammar node is VISIBLE to the clinician UI instead of
   * looking like a model that found nothing to correct.
   */
  private async resolveCorrectionPrompt(config: Readonly<Record<string, unknown>>): Promise<string> {
    return this.resolveGovernedNodePrompt(config, 'correction');
  }

  /**
   * Lane N — mine IMPORTANT FINDINGS from the consultation context, by the TENANT'S instruction.
   *
   * ## There is no importance logic in this method, and that is the design
   *
   * asked the owner what makes information "important". The answer was not a
   * severity scale:
   *
   * > "'Important' information or findings will be mined/generated/extracted by agent following a
   * > set of instructions defined/declared/overwriten by tenant admin for using LLM to detect,
   * > extract, picking-up knowledge from consultation context (transcription, consultation context
   * > items, etc...)"
   *
   * So the system prompt is the node's bound `promptTemplateId`, resolved APPROVED, and an
   * unbound / unapproved / empty template THROWS so the executor degrades the node with a named
   * reason. It does not fall back to a default, and it must never grow one: a constant here would
   * be this service deciding what is clinically important for every tenant on the platform, which
   * is exactly the hardcoded configuration `00-project-context.md` §Configuration Principles
   * forbids — and a far worse instance of it than a mis-placed timeout.
   *
   * Nothing below inspects, ranks, filters or re-labels what comes back beyond dropping rows a
   * client could not anchor a highlight to. `type` is whatever label the tenant's instruction told
   * the model to assign.
   *
   * ## Selection is fail-CLOSED, exactly like the running note
   *
   * Provider/model resolve tenant -> SYSTEM through the same `resolveTextSelection(…, 'live')`
   * path `callText` uses; there is no env fallback.
   */
  private async extractImportantFindings(
    input: { sourceText: string; context: unknown[]; entities: LiveSummaryEntityDto[]; tenantId: string; config: Readonly<Record<string, unknown>> },
    signal?: AbortSignal,
    // TASK-1050 W2g — for the correlation headers and region items only; trailing + optional so every
    // positional caller keeps its arity. The usage row stays tenant-attributed, as before.
    consultationId?: string | null,
    // TASK-1076 — the selected NER row's hygiene, so a finding the row's stoplist names is not shown.
    hygiene: EntityHygieneOptions = {},
  ): Promise<{ findings: LiveSummaryEntityDto[] }> {
    const { sourceText, context, entities, tenantId, config } = input;
    const systemPrompt = await this.resolveGovernedNodePrompt(config, 'findings');

    // TASK-1049 F3 (TASK-1050 W2g) — the transcript and context are DATA: the SAME JSON the node's
    // instruction was written against, now carried in the `transcript` EXTERNAL_DATA block instead of
    // being the raw prompt (screened as an INSTRUCTION), under a composed, governed system.
    const composed = composeLiveDataCall({
      tenantId,
      templateRef: `live:findings:${String(input.config.promptTemplateId ?? '')}`,
      instruction: systemPrompt,
      instructionLabel: 'findings',
      blocks: [
        {
          key: LIVE_TRANSCRIPT_REGION_KEY,
          label: 'Transcript, context and detected entities (JSON)',
          // The context the owner's sentence names, handed over as authored. Entity spans ride along
          // as DETECTOR HINTS, the same "one call, two uses" the grammar pass makes.
          content: JSON.stringify({
            transcript: sourceText,
            ...(context.length > 0 ? { context } : {}),
            ...(entities.length > 0 ? { entities: entities.map((e) => ({ start: e.start, end: e.end, text: e.text, type: e.type })) } : {}),
          }),
        },
      ],
    });
    // TASK-890 §3.13 — Lane N's mining call is a generation too. Its usage row stays attributed to
    // the tenant alone (threading the consultation into the ledger is a follow-up); the id now only
    // rides the TASK-1050 correlation headers.
    const { response } = await this.postLiveDataCall(
      composed,
      tenantId,
      signal,
      consultationId,
      await this.transcriptRegionItems(consultationId),
      null,
    );

    const maxFindings = typeof config.maxFindings === 'number' && config.maxFindings > 0 ? Math.floor(config.maxFindings) : DEFAULT_MAX_FINDINGS;
    return { findings: parseImportantFindings(mapTextGenerateResponse(response.data).summary, maxFindings, hygiene) };
  }

  /**
   * Resolve a GOVERNED per-node prompt from its `promptTemplateId` binding.
   *
   * Throws rather than defaulting, and the executor turns the throw into a `degraded` outcome
   * with a typed event — so an unconfigured node is VISIBLE to the clinician UI instead of looking
   * like a model that found nothing.
   *
   * Generalised out of `resolveCorrectionPrompt` when Lane N added a second node with the same
   * binding: two copies of "resolve a template, insist it is APPROVED, refuse to default" is two
   * places for the approval check to be forgotten.
   */
  private async resolveGovernedNodePrompt(config: Readonly<Record<string, unknown>>, label: string): Promise<string> {
    const templateId = typeof config.promptTemplateId === 'string' ? config.promptTemplateId : null;
    if (!templateId) throw new Error(`no_${label}_prompt_bound`);
    if (!this.promptTemplateRepository) throw new Error('prompt_repository_unavailable');

    const template = await this.promptTemplateRepository.findById(templateId).catch(() => null);
    if (!template) throw new Error(`${label}_prompt_not_found`);
    // Same bar `PromptResolutionService` holds every governed prompt to.
    if (template.status !== 'APPROVED') throw new Error(`${label}_prompt_not_approved`);
    const content = template.content?.trim();
    if (!content) throw new Error(`${label}_prompt_empty`);
    return content;
  }

  /**
   * extract the AD-1 GenerationStats block from the TEXT
   * `/generate` response for the SSE payload. Passes the normalized headline
   * fields through near-verbatim (snake_case, matching the TEXT contract) minus
   * `engine_native` (the raw per-provider blob stays server-side, off the
   * browser stream). Returns `null` when the `stats` block is absent (legacy
   * response) or null (idempotency-cache hit) so the flush omits `metadata`.
   */
  private parseGenerationStats(data: unknown): LiveSummaryStatsDto | null {
    const raw = (data as { stats?: unknown } | null | undefined)?.stats;
    if (!raw || typeof raw !== 'object') return null;
    const rest = { ...(raw as Record<string, unknown>) };
    delete rest.engine_native;
    return rest as LiveSummaryStatsDto;
  }

  // `callNlp` + `mapVitals` were RELOCATED VERBATIM to
  // `live-tool-registry.ts` (`NlpExtractionTool`) — same URL, same payload,
  // same mapping, same 30s timeout. The flush reaches them via the registry.

  /** Merge vitals field-wise across flushes — a later non-null value wins; prior values persist. */
  private mergeVitals(prior: LiveSummaryVitalsDto | undefined, next: LiveSummaryVitalsDto | undefined): LiveSummaryVitalsDto | undefined {
    if (!prior) return next;
    if (!next) return prior;
    const merged = { ...prior, ...next };
    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  /**
   * Ground transcript-extracted entities to the rendered note.
   *
   * NER runs over the raw transcript (the source of truth), so every candidate entity is
   * transcript-supported by construction. To highlight it in the note the panel renders, each
   * entity's surface form is RE-LOCATED within `runningSummary` and its `start`/`end` set to
   * that span — so highlight offsets always index the rendered surface, never a different
   * string (the raw NER offsets index the transcript delta, not the note). An entity whose
   * surface form does not occur in the note is DROPPED: there is nothing to anchor a highlight
   * to, and — because NER never sees the note — a note-only (hallucinated) mention is never a
   * candidate here, closing the hallucination-laundering path.
   *
   * De-duplicated by (case-folded text + type); the first note occurrence wins and input order
   * is otherwise preserved (prior entities before this flush's newly-extracted ones — the merge
   * that preserves recall across flushes). Matching is case-insensitive so a sentence-cased note
   * token still grounds its transcript mention; it is purely lexical (no model) — a paraphrased
   * mention that shares no surface form with the note is intentionally not surfaced (source-
   * faithful over recall).
   */
  /**
   * A2 — rebase a flush's RAW NER offsets onto the UTTERANCE that produced them.
   *
   * ## What comes in, and why it cannot be published as it stands
   *
   * `transcriptStart`/`transcriptEnd` (live-tool-registry) index `nerSourceText` — the per-flush
   * transcript DELTA. That string is internal: it is a window whose bounds move every turn and
   * which no consumer ever receives. An offset into it is not an anchor, it is a coincidence.
   *
   * ## What goes out
   *
   * `session.pendingGraphSegments` describes exactly that same string as `[charStart, charEnd)`
   * ranges per utterance, built from the same range in the same order (`buildGraphSegments`), so
   * the segment CONTAINING an entity is a lookup rather than a text search a repeated phrase could
   * fool. The entity then carries the segment's own id (`utt-<utteranceIndex>`, which is what
   * `ingestSegment` stamps and what the downlink `utteranceIndex` equals) and offsets into THAT
   * segment's text — stable for as long as the utterance exists, which is the property a
   * "jump to transcript" citation needs and a delta offset never had.
   *
   * ## When it refuses
   *
   * All three fields are dropped — never partially kept, never guessed — when the entity cannot be
   * tied to one timed utterance:
   *  - the producer sent no offsets at all (a findings node, a manual entity);
   *  - the span falls in an UNTIMED part, which `buildGraphSegments` omits by construction rather
   *     than claim a fabricated `start: 0` for;
   *  - the span STRADDLES two utterances, where a clamped offset would silently cite text the
   *     entity was not extracted from (the same rule `reanchorAnnotations#localSpan` applies).
   *
   * A dropped anchor costs a console its "jump to transcript" link for that entity; a wrong one
   * costs it the clinician's trust in every link.
   */
  private anchorEntitiesToTranscript(
    entities: readonly LiveSummaryEntityDto[],
    segments: readonly RealtimeTranscriptSegment[] | undefined,
  ): LiveSummaryEntityDto[] {
    return entities.map((entity) => {
      // Stripped up front so a refusal below can never leave a delta-relative number behind, and
      // so a producer cannot smuggle in a `transcriptSegmentId` this pass did not verify.
      const { transcriptSegmentId: _claimed, transcriptStart, transcriptEnd, ...rest } = entity;
      if (typeof transcriptStart !== 'number' || typeof transcriptEnd !== 'number') return rest;

      const segment = segments?.find((candidate) => transcriptStart >= candidate.charStart && transcriptStart < candidate.charEnd);
      if (!segment || segment.utteranceIndex === undefined) return rest;
      if (transcriptEnd > segment.charEnd) return rest;

      return {
        ...rest,
        transcriptSegmentId: `utt-${segment.utteranceIndex}`,
        transcriptStart: transcriptStart - segment.charStart,
        transcriptEnd: transcriptEnd - segment.charStart,
      };
    });
  }

  /**
   * TASK-1059 RC-5 — the entities a flush publishes.
   *
   * A note exists and this flush succeeded ⇒ {@link groundEntitiesToNote}, unchanged: only mentions
   * the rendered note carries, with note offsets.
   *
   * No note yet, or this flush FAILED ⇒ the note-grounded ones first (when a last-good note exists),
   * then every other transcript-supported mention, deduplicated by text and class, WITHOUT note
   * offsets — they keep only their transcript anchor (`transcriptSegmentId` / `transcriptStart` /
   * `transcriptEnd`), which is exactly what NER established. Nothing is invented: no `start`/`end` is
   * claimed for a note that does not contain the mention. They are grounded by the first successful
   * flush after, which receives them back as the prior set.
   */
  private publishableEntities(
    entities: LiveSummaryEntityDto[],
    note: string,
    flushFailed: boolean,
    hygiene: EntityHygieneOptions = {},
  ): LiveSummaryEntityDto[] {
    const grounded = this.groundEntitiesToNote(entities, note, hygiene);
    if (note && !flushFailed) return grounded;
    const anchored: LiveSummaryEntityDto[] = [];
    for (const entity of entities) {
      if (!(entity.text ?? '').trim()) continue;
      const { start: _noteStart, end: _noteEnd, ...transcriptAnchored } = entity;
      anchored.push(transcriptAnchored);
    }
    // TASK-1075 — one entry / one label per text across both sets; the grounded copy (listed first) wins.
    return sanitizeLiveEntities([...grounded, ...anchored], hygiene);
  }

  /**
   * The EARLY entity snapshot — published the moment a realtime NER stage answers, instead of
   * waiting for the note generation of the same flush (~4 s against ~60 s on the dev serving tier).
   *
   * It is the note the session ALREADY shows (`lastPayload`, or the empty note when there is none
   * yet) with this flush's transcript-anchored entities merged in, through
   * {@link publishableEntities} as a flush that produced no note of its own. Nothing else of the
   * note changes, so it can never blank or regress it.
   *
   * Ordering: it is dropped when the flush has been superseded, when the session is stopping, or
   * when a newer payload became the session's last-good while NER was running — an early snapshot
   * must never replace a newer full flush. It becomes the last-good itself, so a stop that
   * supersedes the generation still closes with these entities. Best-effort like every publish.
   */
  private async publishEarlyEntities(session: LiveSession, extracted: LiveSummaryEntityDto[], isStale: () => boolean): Promise<void> {
    if (extracted.length === 0) return;
    const base = session.lastPayload;
    if (session.stopping || isStale()) return;
    const anchored = this.anchorEntitiesToTranscript(extracted, session.pendingGraphSegments);
    // Already settled in the ordinary case (the flush started the read); awaited only when it is not.
    const cached = session.entityHygiene;
    const hygiene = cached?.generation === session.generation && cached.settled ? cached.settled : await this.entityHygieneFor(session);
    if (session.stopping || isStale()) return;
    const entities = this.publishableEntities([...(base?.entities ?? []), ...anchored], base?.runningSummary ?? '', true, hygiene);
    // Checked again immediately before the write: nothing may have replaced `base` meanwhile.
    if (session.stopping || isStale() || session.lastPayload !== base) return;
    const payload: LiveSummaryEventDto = {
      ...(base ?? this.emptyPayload(session.consultationId)),
      entities,
      updatedAt: new Date().toISOString(),
    };
    session.lastPayload = payload;
    await this.safePublish(session.consultationId, payload);
  }

  /**
   * TASK-1079 r17 lane L (f) — the session's utterances with the speaker the client declared for each
   * (`transcriptSegments` is index-aligned with `transcriptParts`), as `TurnGrounding.utterances`.
   * Empty object when no utterance carries a speaker: the turn is then never judged by who spoke.
   */
  private speakerUtterances(session: LiveSession): { utterances?: ReadonlyArray<{ text: string; speaker?: string; role?: SpeakerRole }> } {
    const utterances: Array<{ text: string; speaker?: string; role?: SpeakerRole }> = [];
    let labelled = false;
    for (let i = 0; i < session.transcriptParts.length; i++) {
      const text = session.transcriptParts[i];
      if (!text) continue;
      // TASK-1092 wave-6 lane B — the ROLE the client declared wins over an anonymous diarizer cluster
      // ("Speaker 0"): the turn contract judges by role (clinician or not), which only the declaration states.
      const segment = session.transcriptSegments[i];
      // TASK-1100 AC-5 / OD-3 — and a declared ROLE wins over every label: the turn contract judges
      // `role === 'CLINICIAN'` first, and the label is then the tenant's display text for it.
      const role = segment?.speakerRole ?? declaredSpeakerRole(segment?.metadata) ?? segment?.declaredSpeakerRole;
      const speaker = role
        ? resolveSpeakerAttribution({ sessionRole: role, displayLabels: session.speakerRoleLabels }).speakerLabel
        : (declaredSpeakerLabel(segment?.metadata) ?? segment?.declaredSpeaker ?? segment?.speaker);
      if (speaker || role) labelled = true;
      utterances.push({ text, ...(speaker ? { speaker } : {}), ...(role ? { role } : {}) });
    }
    return labelled ? { utterances } : {};
  }

  /**
   * TASK-1092 wave-6 lane B (N8/F9, e2e r20) — attribute each final to the `speaker_label` the client
   * declared over its audio. This service's STT subscription carries no `metadata` (the gateway echoes the
   * timeline on the captions subscription only), and ArcaAI's ASR runs without diarization, so before
   * this every utterance reached the turn contract unlabelled and every speaker-judged rule stood down:
   * the doctor's advice, review and safety net never reached the plan, and a doctor's question was
   * written as content. The gateway mirrors the timeline to Redis (`stream-session-marks:<sessionId>`,
   * which the transcript record already reads); one GET per STT session that still has an unresolved
   * final, per flush. A resolved final keeps its label; an unresolved one is asked again next flush (a
   * late first declaration applies from the start of the audio). Never rejects: a missing, corrupt or
   * unreachable record costs the labels, never the flush. `null` (synchronously) when no final waits for
   * a label, so a session without a timeline adds no await to the flush.
   */
  private resolveDeclaredSpeakers(session: LiveSession): Promise<void> | null {
    const pending = new Map<string, LiveTranscriptSegment[]>();
    for (const segment of session.transcriptSegments) {
      if (
        !segment?.sttSessionId ||
        segment.declaredSpeaker ||
        segment.declaredSpeakerRole ||
        segment.speakerRole ||
        declaredSpeakerLabel(segment.metadata) ||
        declaredSpeakerRole(segment.metadata)
      )
        continue;
      if (segment.startTime === undefined || segment.endTime === undefined) continue;
      const list = pending.get(segment.sttSessionId) ?? [];
      list.push(segment);
      pending.set(segment.sttSessionId, list);
    }
    if (pending.size === 0) return null;
    return Promise.all(
      [...pending.entries()].map(async ([sttSessionId, segments]) => {
        try {
          const raw = await this.cacheService.get(`${STREAM_SESSION_MARKS_KEY_PREFIX}${sttSessionId}`);
          if (typeof raw !== 'string' || raw.length === 0) return;
          const { spans } = parseMetadataMarks(JSON.parse(raw));
          if (spans.length === 0) return;
          for (const segment of segments) {
            // TASK-1100 PB-1 — the declaration in force over the larger share of the final: its role and its label.
            const declared = metadataInForce(clipSpansToWindow(spans, segment.startTime!, segment.endTime!, segment.endTime!));
            const role = declaredSpeakerRole(declared);
            const label = declaredSpeakerLabel(declared);
            if (role) segment.declaredSpeakerRole = role;
            if (label) segment.declaredSpeaker = label.trim();
          }
        } catch (error) {
          this.logger.warn({
            message: 'Declared speaker timeline could not be read — the flush runs without speaker labels',
            consultationId: session.consultationId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    ).then(() => undefined);
  }

  /**
   * TASK-1100 — the tenant's role display labels (`consultation.speakerRoles.displayLabels`,
   * open-to-default), onto the session. Never throws: unwired, absent or failing → the default stays.
   */
  private async loadSpeakerRoleLabels(session: LiveSession): Promise<void> {
    if (!this.effectiveSettings || !session.tenantId) return;
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { tenantId: session.tenantId });
      session.speakerRoleLabels = resolveSpeakerRoleDisplayLabels(resolved.value);
    } catch (error) {
      this.logger.warn({
        message: 'consultation.speakerRoles.displayLabels could not be resolved — showing the default role labels',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1079 r17 (D10) — the governed stop-time NER budget, clamped into the descriptor's bounds.
   * Never throws: an unwired facade, an absent row or a backend failure all mean the fallback — a
   * settings outage must not slow or fail the stop.
   */
  private async resolveStopNerTimeoutMs(tenantId: string | undefined): Promise<number> {
    if (!this.effectiveSettings || !tenantId) return this.STOP_NER_TIMEOUT_MS;
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY, { tenantId });
      const stored = storedNumber(resolved);
      if (stored === undefined) return this.STOP_NER_TIMEOUT_MS;
      return Math.min(CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MAX, Math.max(CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MIN, stored));
    } catch (error) {
      this.logger.warn({
        message: 'consultation.realtime.stopNerTimeoutMs could not be resolved — using the default',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return this.STOP_NER_TIMEOUT_MS;
    }
  }

  /**
   * NER over the transcript tail no flush consumed, at stop — the closing snapshot's only source of
   * entities for whatever was said after the last flush (or before the first one finished).
   *
   * Never a generation: only the extraction call, bounded by {@link STOP_NER_TIMEOUT_MS} so the stop
   * is not held by a slow NLP. Gated by the session's frozen tool plan exactly as a flush's NER is.
   * `[]` on an empty tail, a disabled plan, a timeout or a failure — the consultation then closes
   * exactly as it would have without this pass.
   */
  private async extractStopTailEntities(session: LiveSession): Promise<LiveSummaryEntityDto[]> {
    const from = session.flushedTranscriptCount;
    const to = session.transcriptParts.length;
    if (to <= from) return [];
    if (!this.toolRegistry.isEnabled(session.agentSnapshot?.toolPlan ?? DEFAULT_LIVE_TOOL_PLAN, 'ner')) return [];
    const sourceText = session.transcriptParts.slice(from, to).join(' ');
    if (!sourceText.trim()) return [];

    const budgetMs = await this.resolveStopNerTimeoutMs(session.tenantId);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`NER at stop exceeded ${budgetMs} ms`));
      }, budgetMs);
    });
    try {
      const result = await Promise.race([
        this.toolRegistry.extraction().execute({ sourceText, tenantId: session.tenantId }, controller.signal),
        timedOut,
      ]);
      return this.anchorEntitiesToTranscript(result.entities, this.buildGraphSegments(session, from, to));
    } catch (error) {
      this.logger.warn({
        message: 'NER over the transcript tail at stop did not complete — closing with the last published entities',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * TASK-1075 — located on word boundaries (a mention the rendered note does not carry is dropped),
   * then one entry and one label per normalised text with contained fragments collapsed, so the live
   * view shows what the served Key Findings will. First seen wins a label tie across flushes.
   */
  private groundEntitiesToNote(entities: LiveSummaryEntityDto[], note: string, hygiene: EntityHygieneOptions = {}): LiveSummaryEntityDto[] {
    return groundEntitiesInNote(entities, note, hygiene);
  }

  /**
   * TASK-1076 — the selected NER row's entity hygiene for this flush: one `nlp.ner` selection read
   * per flush generation, shared by the entity grounding, the union sanitise and the findings parse
   * (the extraction tool already applies it to the raw NER output). Hygiene is a TUNING knob, so an
   * unresolved selection (no routing service, no row) falls back to the code defaults (`{}`) rather
   * than failing the flush.
   */
  private entityHygieneFor(session: LiveSession): Promise<EntityHygieneOptions> {
    const cached = session.entityHygiene;
    if (cached && cached.generation === session.generation) return cached.value;
    const row = resolveNerModelSelection(this.routingPolicies, this.cls, this.logger).then(
      (selection): EntityHygieneOptions => selection.hygiene ?? {},
      (): EntityHygieneOptions => ({}),
    );
    const entry: { generation: number; value: Promise<EntityHygieneOptions>; settled?: EntityHygieneOptions } = {
      generation: session.generation,
      // TASK-1079 r14 lane V (e) — the live chip filter (settings) beside the row's own hygiene.
      // TASK-1092 NL — no chip is judged by its script (owner, 2026-10-22: "Do NOT filter any words").
      value: Promise.all([row, this.resolveLiveChipFilter(session.tenantId)]).then(
        ([hygiene, chips]): EntityHygieneOptions =>
          (entry.settled = {
            ...hygiene,
            stoplist: [...new Set([...(hygiene.stoplist ?? []), ...chips.stoplist])],
            minConfidence: chips.minConfidence,
          }),
      ),
    };
    session.entityHygiene = entry;
    return entry.value;
  }

  /**
   * TASK-1079 r14 lane V (e) — `consultation.realtime.entities.stoplist` / `.minConfidence` for the
   * session's tenant. Tuning knobs (open-to-default): an unwired settings graph, an unusable value or a
   * failing read answers the descriptors' code defaults — logged — and never fails the flush.
   */
  private async resolveLiveChipFilter(tenantId: string | undefined): Promise<{ stoplist: readonly string[]; minConfidence: number }> {
    const fallback = { stoplist: CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT, minConfidence: CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT };
    if (!this.effectiveSettings) return fallback;
    try {
      const ctx = { tenantId };
      const [stoplist, minConfidence] = await Promise.all([
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY, ctx),
        this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY, ctx),
      ]);
      return {
        stoplist: Array.isArray(stoplist.value) ? stoplist.value.filter((term): term is string => typeof term === 'string') : fallback.stoplist,
        minConfidence: typeof minConfidence.value === 'number' && Number.isFinite(minConfidence.value) ? minConfidence.value : fallback.minConfidence,
      };
    } catch (error) {
      this.logger.warn({
        message: 'consultation.realtime.entities.* could not be resolved — filtering live chips with the code defaults',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return fallback;
    }
  }

  // `checkGroundedness` + `mapGroundednessResponse` were RELOCATED
  // VERBATIM to `live-tool-registry.ts` (`GuardrailGroundednessTool`) — same
  // endpoint, same bounded retry, same fail-CLOSED mapping.

  private channel(consultationId: string): string {
    return `${this.CHANNEL_PREFIX}${consultationId}`;
  }

  /** Cross-instance control channel — carries `stop` so a non-owner can end the owner's session (P1-A). */
  private controlChannel(consultationId: string): string {
    return `${this.CHANNEL_PREFIX}${consultationId}:control`;
  }

  /** The owner registry key ({@link OWNER_PREFIX}). */
  private ownerKey(consultationId: string): string {
    return `${this.OWNER_PREFIX}${consultationId}`;
  }

  /** Single-owner lock key (P1-A). */
  private lockKey(consultationId: string): string {
    return `${this.CHANNEL_PREFIX}${consultationId}:lock`;
  }

  /**
   * The session's FROZEN agent snapshot. TTL = `LOCK_TTL`,
   * refreshed by the fenced lock-renewal loop, so the pin lives exactly as long
   * as the ownership it belongs to.
   */
  private agentKey(consultationId: string): string {
    return `${this.CHANNEL_PREFIX}${consultationId}:agent`;
  }

  private snapshotKey(consultationId: string): string {
    return `${this.CHANNEL_PREFIX}${consultationId}:last`;
  }

  /**
   * The last `presummary` event, cached for late join beside — never inside — the whole-document
   * snapshot. Two keys because they are two different documents: `…:last` is the clinician's
   * running note, this is the warm-start material that precedes it.
   */
  private preSummaryKey(consultationId: string): string {
    return `${this.CHANNEL_PREFIX}${consultationId}:presummary:last`;
  }

  // ------------------------------------------------------------------
  // TASK-932 R-16a — the LIVE HANDOFF
  //
  // The durable interpreter skips every `realtime` node of a consultation-bound run so exactly
  // one runtime executes it (`_has_live_owner`). That is right, and it left the durable half
  // with nothing to bind: `n_finalize` — the seeded `casenote-finalization` agent, `execution:
  // { lane: durable, cadence: onEnd }` — resolved `bound_inputs: {}` and degraded
  // "core.agent: nothing bound on `in`/`context` to generate from" on every consultation the
  // platform has ever run. These three methods are the bridge.
  // ------------------------------------------------------------------

  /** Where one consultation's handoff record lives. */
  private handoffKey(consultationId: string): string {
    return `${this.HANDOFF_PREFIX}${consultationId}`;
  }

  /** Where one consultation's "handoff pending" marker lives ({@link markHandoffPending}). */
  private handoffPendingKey(consultationId: string): string {
    return `${this.HANDOFF_PENDING_PREFIX}${consultationId}`;
  }

  /** Best-effort: a marker left behind expires with its TTL. */
  private async clearHandoffPending(consultationId: string): Promise<void> {
    try {
      await this.cacheService.del(this.handoffPendingKey(consultationId));
    } catch (error) {
      this.logger.warn({
        message: 'Live handoff pending marker could not be cleared — it expires with its TTL',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A read failure answers "not pending", which is exactly the behaviour before the marker existed. */
  private async isHandoffPending(consultationId: string): Promise<boolean> {
    try {
      return await this.cacheService.exists(this.handoffPendingKey(consultationId));
    } catch {
      return false;
    }
  }

  /**
   * Fold ONE flush's successful node outputs into the session's accumulated set.
   *
   * Pure bookkeeping, deliberately: no I/O, no publish, nothing that can fail a flush. A node
   * that degraded this flush contributes nothing and does NOT erase what it produced earlier —
   * the finalizer wants the best the live lane reached, not the tail of it.
   */
  private captureLiveNodeOutputs(session: LiveSession, run: RealtimeRunResult): void {
    if (run.outputs.size === 0) return;
    const accumulated = session.liveNodeOutputs ?? (session.liveNodeOutputs = {});
    for (const [nodeId, output] of run.outputs) {
      accumulated[nodeId] = output;
    }
  }

  /**
   * Write the session's accumulated live outputs where the durable run can read them.
   *
   * Called from `stop()` BEFORE `teardownLocal`, which is the only moment both facts are true:
   * the session still holds its outputs, and no further flush will add to them.
   *
   * A write failure is logged at ERROR, not swallowed quietly and not thrown. Not thrown,
   * because a clinician pressing stop must always get their recording stopped; at ERROR,
   * because the consequence is a consultation whose note never finalizes — the interpreter
   * keeps answering "not ended yet" until its own bound expires and then degrades with a named
   * reason. That is a visible, recoverable failure, and it deserves to be visible.
   *
   * A session that produced NOTHING still writes a record. "The live lane ran and produced
   * nothing" and "the live lane has not handed off yet" are different states and the durable
   * poll waits on exactly that difference; conflating them would park the run for two hours on
   * a consultation that was simply silent.
   */
  private async persistLiveHandoff(session: LiveSession): Promise<void> {
    // TASK-1022 — the headings the session FROZE (`ensureTemplateResolved`), captured while the
    // snapshot still exists: the durable finalizer is told to use exactly these, in this order.
    const documentHeadings = frozenDocumentHeadings(session.templateSnapshot);
    // TASK-1045 — and the template itself, so the note plan's sections are those same headings.
    const documentTemplateSlug = session.templateSnapshot?.templateId ? session.templateSnapshot.slug : undefined;
    // TASK-1045 — the note nodes the durable finalizer reads, so the read can hand them the plan
    // even when the stop came before the live lane produced anything for them.
    const lane = session.laneSnapshot ?? (await session.lanePromise?.catch(() => null)) ?? null;
    const noteNodeIds = [...(lane?.handoffNoteNodeIds ?? [])];
    // The encounter this record is for, so a later encounter's read never takes it for its own.
    const encounterSeq = await this.sessionEncounterSeq(session);
    const record: LiveHandoffRecord = {
      endedAt: new Date().toISOString(),
      tenantId: session.tenantId,
      // TASK-1022 — summary outputs carry the HEADED note as `text` (see `headedHandoffOutputs`).
      outputs: headedHandoffOutputs(session.liveNodeOutputs ?? {}),
      ...(documentHeadings.length > 0 ? { documentHeadings } : {}),
      ...(documentTemplateSlug ? { documentTemplateSlug } : {}),
      ...(noteNodeIds.length > 0 ? { noteNodeIds } : {}),
      ...(typeof encounterSeq === 'number' ? { encounterSeq } : {}),
    };
    try {
      await this.cacheService.setex(this.handoffKey(session.consultationId), this.HANDOFF_TTL, JSON.stringify(record));
    } catch (error) {
      this.logger.error({
        message:
          'Live handoff could not be written — the durable run will not be able to bind this consultation’s note and its finalize will degrade',
        consultationId: session.consultationId,
        // PHI-safe: node ids and a count, never the note.
        nodeIds: Object.keys(record.outputs),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-932 R-16a — the durable interpreter's read of this consultation's live handoff.
   *
   * Answers three states, and the distinction between the last two is the whole contract:
   *
   *  * **not ended** — a handoff record has not been written and the consultation can still
   *    produce one (it is `OPEN` / `RECORDING` / `PAUSED`, or its stop is still
   *    draining — {@link markHandoffPending}). The caller polls.
   *  * **ended with outputs** — the live lane handed off. `outputs` is filtered to the node ids
   *    the caller asked about, so a graph is never told about a lane it does not have.
   *  * **ended with nothing** — a consultation that never recorded, or one whose lifecycle has
   *    moved past capture without a record (a stop routed to an instance that owned no session,
   *    or a Redis eviction). Empty is reported honestly; the finalizer then degrades with its
   *    own named reason rather than being handed a fabricated note.
   *
   * `context` is resolved HERE, once, and only when the handoff has actually ended: the
   * clinician's effective DNA writing style, gated by the tenant AND doctor toggles the
   * doctor-facing reads use. Resolving it here rather than stamping it into the run payload at
   * dispatch is deliberate — it means the style cannot be supplied, or spoofed, by a caller.
   */
  async readLiveHandoff(consultationId: string, nodeIds: readonly string[] = [], runId?: string): Promise<LiveHandoffResponse> {
    let record = await this.readLiveHandoffRecord(consultationId);
    const consultation = await this.loadConsultationForHandoff(consultationId);
    // Capture is over the moment the consultation leaves the states that can still produce it.
    // `STOPPED` counts as ended on purpose: it means capture stopped, so nothing more is
    // coming, and a run must not wait two hours for a record that a non-owner stop never wrote.
    // The one exception is a stop still draining in the background: its record IS
    // coming, and the pending marker says so until it lands.
    //
    // TASK-1022 L-RESUME — both "not yet" answers hold EVEN WITH a record in place. The record is
    // keyed by consultation and outlives its recording (2h), so on a RESUMED consultation it is the
    // EARLIER recording's handoff: while the consultation records again, or while the resumed stop
    // still drains, the handoff that matters has not been written yet. A governed resume starts a
    // fresh run at that stop, and with the old `!record &&` guard its first poll finalised the
    // first recording's note on the spot.
    const stillLive = consultation !== null && LIVE_CAPTURE_STATUSES.has(String(consultation.status ?? ''));
    if (stillLive || (await this.isHandoffPending(consultationId))) return { ended: false, outputs: {}, context: {} };
    // TASK-1101 (AC-5) — manual mode: the stop finalised the transcript only. The run waits, declared
    // as such, until a summary request releases this transcript state (OD-3a; its 2 h ceiling still applies).
    if (consultation && (await this.heldForSummaryRequest(consultation, runId))) {
      return { ended: false, outputs: {}, context: {}, pendingReason: SUMMARY_TRIGGER_MANUAL_PENDING_REASON };
    }

    // Capture is over and no usable record exists — the owner's pod went away, or the stop reached
    // an instance that never held the session, or the only record is an earlier encounter's. Rebuild
    // it from durable state so the note (and a "generate now" retry) still has something to bind.
    if (consultation && handoffNeedsRebuild(record, consultation)) {
      record = (await this.rebuildHandoffFromDurableState(consultationId, consultation)) ?? record;
    }

    const requested = new Set(nodeIds);
    const isRequested = (nodeId: string): boolean => requested.size === 0 || requested.has(nodeId);
    const filtered = Object.fromEntries(Object.entries(record?.outputs ?? {}).filter(([nodeId]) => isRequested(nodeId)));
    // TASK-1045 — a note node the live lane never reached (a stop before its first flush) still
    // gets the plan: the note is written from the transcript record, not from the live text.
    const noteNodeIds = new Set((record?.noteNodeIds ?? []).filter(isRequested));
    const outputs = record ? await this.withNotePlan(consultationId, consultation, record, filtered, noteNodeIds, runId) : filtered;
    // The note plan is still composing past the read's bound: "ask again", declared as such.
    if (outputs === null) return { ended: false, outputs: {}, context: {}, pendingReason: LIVE_HANDOFF_PENDING_NOTE_PLAN };
    return {
      ended: true,
      ...(record ? { endedAt: record.endedAt } : {}),
      outputs,
      // TASK-1022 — the headings ride the RECORD, not the consultation row, so they are published
      // whenever the live session froze a template, even if the row itself cannot be read.
      context: { ...(await this.resolveHandoffContext(consultation)), ...documentHeadingsContext(record?.documentHeadings) },
    };
  }

  /**
   * TASK-1101 — whether a STOPPED manual-mode consultation's handoff is still held: no release names
   * its current transcript state (the FULL_TRANSCRIPT at its current version; `none` before one exists)
   * and, when the read carries one, this run.
   */
  private async heldForSummaryRequest(consultation: ConsultationEntity, runId?: string): Promise<boolean> {
    if (!this.summaryTrigger || String(consultation.status) !== 'STOPPED') return false;
    if (!(await this.summaryTrigger.isManual(consultation))) return false;
    const found = await this.contextItemRepository?.findFullTranscript(consultation.id);
    const stateKey = found && found.consultationId === consultation.id ? refinalizeStateKey(found) : 'none';
    return !(await this.summaryTrigger.isReleased(consultation, { stateKey, ...(runId ? { runId } : {}) }));
  }

  /**
   * TASK-1045 — the handoff's note outputs, pointed at the consultation's composed note plan.
   *
   * Every summary-node output (one carrying `sections`) — and every recorded note node
   * (`noteNodeIds`) the live lane never reached — becomes `{ …, text: '', note_plan_ref }`:
   * the durable finalizer executes the plan — every encounter, the results, the earlier note,
   * budgeted against the model's window — and the live lane's running text is no longer the note's
   * input. Other outputs pass through. The plan is composed ONCE per handoff record and transcript
   * (segment head) and remembered on it, so a second read (a retry, a slow first read) reuses it,
   * while the run that supersedes it after a later encounter gets a plan of the whole consultation.
   *
   * A plan that cannot be composed — `NOTE_INPUT_EXCEEDS_CONTEXT`, `NOTE_MODEL_CONTEXT_UNDECLARED`
   * — fails the consultation's processing with that reason, and the note outputs are handed over
   * EMPTY (no text, no sections, `note_plan_error`): the finalizer then has nothing to write from
   * rather than a truncated fallback. Any other failure propagates, which the durable lane reads
   * as "not ready yet". Without a composer wired the outputs are returned unchanged.
   *
   * `null` when a composition is still running after {@link LIVE_HANDOFF_NOTE_PLAN_WAIT_MS}: the read
   * answers "not ended yet" and the composition finishes in the background.
   */
  private async withNotePlan(
    consultationId: string,
    consultation: ConsultationEntity | null,
    record: LiveHandoffRecordWithPlan,
    outputs: Record<string, Record<string, unknown>>,
    noteNodeIds: ReadonlySet<string> = new Set(),
    runId?: string,
  ): Promise<Record<string, Record<string, unknown>> | null> {
    const withNoteNodes: Record<string, Record<string, unknown>> = { ...outputs };
    for (const nodeId of noteNodeIds) withNoteNodes[nodeId] ??= {};
    const isNote = (nodeId: string, output: Record<string, unknown>): boolean => noteNodeIds.has(nodeId) || isNoteOutput(output);
    if (!this.notePlanComposer || !Object.entries(withNoteNodes).some(([nodeId, output]) => isNote(nodeId, output))) return outputs;
    const planned = rememberedPlanIsCurrent(record, consultation, runId)
      ? record
      : await this.awaitHandoffNotePlan(consultationId, consultation, record, runId);
    if (!planned) return null;
    return Object.fromEntries(
      Object.entries(withNoteNodes).map(([nodeId, output]) => {
        if (!isNote(nodeId, output)) return [nodeId, output];
        if (planned.notePlanRef) return [nodeId, { ...output, text: '', note_plan_ref: planned.notePlanRef }];
        const { sections: _dropped, ...rest } = output;
        return [nodeId, { ...rest, text: '', note_plan_error: planned.notePlanError }];
      }),
    );
  }

  /**
   * The composition's outcome if it settles within {@link LIVE_HANDOFF_NOTE_PLAN_WAIT_MS}, otherwise
   * `null` — the composition keeps running, remembers its plan on the record, and a failure after
   * the bound is logged (the next read composes again).
   */
  private async awaitHandoffNotePlan(
    consultationId: string,
    consultation: ConsultationEntity | null,
    record: LiveHandoffRecordWithPlan,
    runId?: string,
  ): Promise<LiveHandoffRecordWithPlan | null> {
    const composition = this.composeHandoffNotePlan(consultationId, consultation, record, runId);
    const waitMs = await this.resolveHandoffNotePlanWaitMs(consultation?.tenantId ?? record.tenantId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    try {
      const planned = await Promise.race([composition, bound]);
      if (planned === null) {
        this.logger.log({ message: 'Live handoff note plan still composing — answering not ended yet', consultationId });
        composition.catch((error: unknown) => {
          this.logger.warn({
            message: 'Live handoff note-plan composition failed after the read answered — the next read composes again',
            consultationId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
      return planned;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The governed note-plan wait for a handoff read, clamped into the descriptor's bounds (the harness
   * timeouts assume the upper one). Never throws: an unwired facade, an absent row or a backend
   * failure all mean the default — a settings outage must not cost the clinician the note.
   */
  private async resolveHandoffNotePlanWaitMs(tenantId: string | undefined): Promise<number> {
    if (!this.effectiveSettings || !tenantId) return LIVE_HANDOFF_NOTE_PLAN_WAIT_MS;
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY, { tenantId });
      const stored = storedNumber(resolved);
      if (stored === undefined) return LIVE_HANDOFF_NOTE_PLAN_WAIT_MS;
      return Math.min(CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX, Math.max(CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MIN, stored));
    } catch (error) {
      this.logger.warn({
        message: 'Live handoff note-plan wait resolution failed — using the default',
        error: error instanceof Error ? error.message : String(error),
      });
      return LIVE_HANDOFF_NOTE_PLAN_WAIT_MS;
    }
  }

  /**
   * Compose (single-flight per consultation on this instance, and per transcript across instances —
   * {@link composeHandoffNotePlanOnce}) and remember the outcome on the handoff record.
   */
  private composeHandoffNotePlan(
    consultationId: string,
    consultation: ConsultationEntity | null,
    record: LiveHandoffRecordWithPlan,
    runId?: string,
  ): Promise<LiveHandoffRecordWithPlan> {
    // Per run (TASK-1075): a superseding run never joins the composition of the run it replaces.
    const flightKey = runId ? `${consultationId}:${runId}` : consultationId;
    const inFlight = this.notePlanCompositions.get(flightKey);
    if (inFlight) return inFlight;
    const composition = this.composeHandoffNotePlanOnce(consultationId, consultation, record, runId);
    this.notePlanCompositions.set(flightKey, composition);
    return composition.finally(() => this.notePlanCompositions.delete(flightKey));
  }

  /** Where the cross-instance claim on one transcript's note-plan composition lives. */
  private notePlanClaimKey(
    consultationId: string,
    consultation: ConsultationEntity | null,
    record: LiveHandoffRecordWithPlan,
    runId?: string,
  ): string {
    const encounter = record.encounterSeq ?? consultation?.currentEncounterSeq ?? '-';
    const head = consultation?.segmentSeqHead ?? '-';
    return `${this.NOTE_PLAN_CLAIM_PREFIX}${consultationId}:${encounter}:${head}${runId ? `:${runId}` : ''}`;
  }

  /**
   * Claim the composition across instances, then compose — or, while another instance holds the
   * claim, wait for the plan it remembers on the shared handoff record. A claim that disappears
   * without a current plan (the claimant failed, or died and the claim expired) is claimed again.
   * A Redis outage (`eval` → `null`) fails open: this instance composes, as a single instance would.
   */
  private async composeHandoffNotePlanOnce(
    consultationId: string,
    consultation: ConsultationEntity | null,
    record: LiveHandoffRecordWithPlan,
    runId?: string,
  ): Promise<LiveHandoffRecordWithPlan> {
    const claimKey = this.notePlanClaimKey(consultationId, consultation, record, runId);
    let logged = false;
    for (;;) {
      const claimed = await this.notePlanClaimScript(LOCK_ACQUIRE_SCRIPT, claimKey, String(this.NOTE_PLAN_CLAIM_TTL));
      if (!(claimed === 0 || claimed === '0')) {
        try {
          return await this.composeAndRememberNotePlan(consultationId, consultation, record, runId);
        } finally {
          await this.notePlanClaimScript(LOCK_RELEASE_SCRIPT, claimKey);
        }
      }
      if (!logged) {
        logged = true;
        this.logger.log({ message: 'Note plan is being composed by another instance — waiting for its plan', consultationId });
      }
      await new Promise((resolve) => setTimeout(resolve, this.NOTE_PLAN_CLAIM_POLL_MS));
      const shared = (await this.readLiveHandoffRecord(consultationId)) as LiveHandoffRecordWithPlan | null;
      if (shared && rememberedPlanIsCurrent(shared, consultation, runId)) return shared;
    }
  }

  /** One claim script; any Redis failure reads as "no answer" (`null`), which fails open. */
  private async notePlanClaimScript(script: string, claimKey: string, ...args: string[]): Promise<unknown> {
    try {
      return await this.cacheService.eval(script, 1, claimKey, this.instanceId, ...args);
    } catch {
      return null;
    }
  }

  /** Compose this transcript's note plan and remember the outcome on the handoff record. */
  private async composeAndRememberNotePlan(
    consultationId: string,
    consultation: ConsultationEntity | null,
    record: LiveHandoffRecordWithPlan,
    runId?: string,
  ): Promise<LiveHandoffRecordWithPlan> {
    const tenantId = record.tenantId || consultation?.tenantId || '';
    // Stale outcomes from an earlier transcript (or run) are dropped; the head and run this one is for are kept.
    const { notePlanRef: _staleRef, notePlanError: _staleError, notePlanRunId: _staleRun, ...fresh } = record;
    const composedFor = {
      ...(typeof consultation?.segmentSeqHead === 'number' ? { notePlanSegmentHead: consultation.segmentSeqHead } : {}),
      ...(runId ? { notePlanRunId: runId } : {}),
    };
    // TASK-1079 r14 — a governed SECTION regenerate: the marker names this run and the sections it
    // rewrites; every other section is carried from the latest version unchanged.
    const marker = runId ? readGoverningEngineMarker(consultation?.metadata) : null;
    const sectionKeys = marker?.workflowRunId === runId ? marker?.regenerateSectionKeys : undefined;
    let planned: LiveHandoffRecordWithPlan;
    try {
      // The department's frozen note shape decides the plan's sections — the headings the
      // finalizer's own prompt lists (`document_headings`); the tenant default would disagree.
      const summary = await this.notePlanComposer!.composeNotePlan(
        consultationId,
        sectionKeys?.length ? { tenantId, mode: 'section_regen', sectionKeys: [...sectionKeys] } : { tenantId, mode: 'final' },
        { documentTemplateSlug: record.documentTemplateSlug ?? null },
      );
      planned = { ...fresh, ...composedFor, notePlanRef: summary.notePlanRef };
      this.logger.log({
        message: 'Note plan composed for the live handoff',
        consultationId,
        planId: summary.notePlanRef.planId,
        mode: summary.notePlanRef.mode,
        strategy: summary.strategy,
        callCount: summary.callCount,
        encounters: summary.encounters,
      });
    } catch (error) {
      const code = refusalCode(error);
      // A section target the note cannot serve fails closed too: re-reading would only refuse again.
      if (!code || !(NOTE_PLAN_FAIL_CLOSED_CODES.has(code) || (sectionKeys?.length && SECTION_REQUEST_REFUSALS.has(code)))) throw error;
      planned = { ...fresh, ...composedFor, notePlanError: code };
      await this.failNotePath(consultationId, consultation, code);
    }
    try {
      await this.cacheService.setex(this.handoffKey(consultationId), this.HANDOFF_TTL, JSON.stringify(planned));
    } catch (error) {
      // The next read composes again; the outcome is the same, only the work is repeated.
      this.logger.warn({
        message: 'Live handoff note-plan outcome could not be remembered on the record',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return planned;
  }

  /** Processing FAILED with the composer's reason — only for a stopped consultation the note path owns. */
  private async failNotePath(consultationId: string, consultation: ConsultationEntity | null, code: string): Promise<void> {
    this.logger.warn({ message: 'Note plan could not be composed — the note path fails closed', consultationId, code });
    if (!this.lifecycleGate || String(consultation?.status ?? '') !== 'STOPPED') return;
    try {
      await this.lifecycleGate.setProcessing(consultationId, ConsultationProcessing.FAILED, code);
    } catch (error) {
      this.logger.warn({
        message: 'Consultation processing could not be set FAILED after a note-plan refusal',
        consultationId,
        code,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Rebuild a consultation's handoff record from DURABLE state, when the live session that should
   * have written it is gone.
   *
   * What a live session contributes to the record beyond its running outputs is what it FROZE at
   * start: the lane (its note nodes), the note shape (its headings and template) and the encounter.
   * Each is re-derived here through the very resolutions `start()` runs, over a shadow session that
   * is never registered, subscribed or published from. The running outputs are not recoverable and
   * are not needed for the note: the note nodes are handed the note plan composed over the stored
   * transcript ({@link withNotePlan}). Single-flight per consultation on this instance; `null` when
   * the rebuild fails, which leaves the read exactly where it was.
   */
  private rebuildHandoffFromDurableState(consultationId: string, consultation: ConsultationEntity): Promise<LiveHandoffRecord | null> {
    const inFlight = this.handoffRebuilds.get(consultationId);
    if (inFlight) return inFlight;
    const rebuild = (async (): Promise<LiveHandoffRecord | null> => {
      const shadow = this.newSessionState({ consultationId, tenantId: consultation.tenantId, userId: consultation.doctorId || undefined });
      shadow.shadow = true;
      shadow.snapshotEncounterSeq = typeof consultation.currentEncounterSeq === 'number' ? consultation.currentEncounterSeq : null;
      shadow.lanePromise = this.ensureLaneResolved(shadow);
      shadow.substratePromise = this.ensureSubstrateResolved(shadow);
      shadow.templatePromise = this.ensureTemplateResolved(shadow);
      await shadow.templatePromise;
      await this.persistLiveHandoff(shadow);
      this.logger.warn({
        message: 'Live handoff rebuilt from durable state — the live session that should have written it is gone',
        consultationId,
        encounterSeq: shadow.snapshotEncounterSeq,
        noteNodeIds: [...(shadow.laneSnapshot?.handoffNoteNodeIds ?? [])],
      });
      return this.readLiveHandoffRecord(consultationId);
    })().catch((error: unknown) => {
      this.logger.error({
        message: 'Live handoff could not be rebuilt from durable state — the read answers what it has',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    this.handoffRebuilds.set(consultationId, rebuild);
    return rebuild.finally(() => this.handoffRebuilds.delete(consultationId));
  }

  /** The stored record, or `null` (absent, evicted, or unparseable — all "no handoff yet"). */
  private async readLiveHandoffRecord(consultationId: string): Promise<LiveHandoffRecord | null> {
    try {
      const raw = await this.cacheService.get(this.handoffKey(consultationId));
      if (!raw) return null;
      const parsed = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as LiveHandoffRecord;
      return parsed && typeof parsed.outputs === 'object' && parsed.outputs !== null ? parsed : null;
    } catch (error) {
      this.logger.warn({
        message: 'Live handoff record could not be read — reporting no handoff',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** The consultation row, or `null` when it cannot be read (no repository, or a bad id). */
  private async loadConsultationForHandoff(consultationId: string): Promise<ConsultationEntity | null> {
    if (!this.consultationRepository) return null;
    try {
      return (await this.consultationRepository.findById(consultationId)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The clinician's EFFECTIVE DNA additions to the run context: the writing STYLE and the
   * REDACTION rules, each admitted by its OWN gate, from ONE report and ONE decrypt.
   *
   * ## Two gates, not one (L2 F-2)
   *
   * `resolveEffectiveDnaStyleEnabled` and `resolveEffectiveDnaRedactionEnabled` answer different
   * questions — an active `agent.dna_style` node vs an active `agent.dna_redaction` node (either
   * satisfied by a `core.agent` that `declaresDna`), and only the redaction node can waive the
   * doctor's opt-in with `requireDoctorOptIn: false`. Gating both halves on the STYLE switch
   * therefore diverged three ways, and the two that matter are UNDER-application: a tenant that
   * declares redaction but not style, and a doctor whose report carries rules but no style text
   * (the old `if (!text) return {}`), both shipped no rules — a note the clinician expected
   * redacted finalizing unredacted, with no FLAG, because `apply_redaction` never ran.
   *
   * The halves are otherwise independent: a style with no rules, rules with no style, both, or
   * neither are all legitimate answers, and the report is read only when at least one gate
   * admits something (PHI is not decrypted to be thrown away).
   *
   * ## What `{}` means
   *
   * `{}` — never a partial or a placeholder — whenever DNA does not apply at all: no
   * consultation, no doctor, no report, both gates off, or an unwired secrets backend. The
   * seeded finalize instruction reads `{{context.dna_style_text | default("")}}`, so an absent
   * style renders as plain clinical prose, which is exactly what "this clinician has no style on
   * file" should produce.
   *
   * A THROWN gate or a failed decrypt is the one case where the halves are not independent: it
   * costs the WHOLE context. That is the fail-closed posture both resolvers document — nothing
   * rides a governance read that did not complete.
   *
   * ## TASK-946 OD-3 — the CLINICAL half, which was missing entirely
   *
   * The durable interpreter builds its `trigger.context` from this object, and the seeded
   * `n_visit` condition compares `trigger.context.visit_type`. This method published only the
   * DNA keys — and `{}` outright whenever DNA did not apply — so the condition evaluated against
   * an absent variable and every one of the eleven published ArcaAI graphs took `else` on the
   * durable lane, documenting every revisit as a first visit. The clinical keys are therefore
   * ALWAYS present once the consultation row is readable, and the DNA half layers on top exactly
   * as it did before: absent means absent, never a placeholder.
   */
  private async resolveHandoffContext(consultation: ConsultationEntity | null): Promise<Record<string, unknown>> {
    if (!consultation) return {};
    return { ...(await this.handoffClinicalContext(consultation)), ...(await this.resolveHandoffDnaContext(consultation)) };
  }

  /**
   * TASK-946 OD-3 — the clinical half of the handoff context.
   *
   * Built from the CONSULTATION ROW, not from the live session, because by the time the durable
   * interpreter reads the handoff the session has been torn down by `stop()`. That costs nothing
   * in fidelity: the row is the very source `ensureSubstrateResolved` freezes
   * `visitType` / `summaryLanguage` / `departmentId` from, so the two lanes read one fact.
   *
   * Values come from `buildPreSummaryVariables` — the same surface-neutral builder
   * `realtimeRunContext` uses — so a field the platform has no value for inherits v1's declared
   * default rather than a newly invented one, and the two lanes cannot drift on what an absent
   * value means. `visit_type` is therefore the catalogue KEY (`new-visit` / `revisit`), which is
   * the enum the seeded CEL compares; `language` is the consultation's declared SOURCE language
   * CODE beside `language_name`, the note's OUTPUT language (TASK-1001: the platform default, never
   * the builder's reading of the source tag), exactly as the realtime context spells the pair.
   *
   * `chief_complaint` is deliberately NOT published: it is an empty-string placeholder the
   * workflow's own trigger-context schema already defaults, and publishing `''` would claim this
   * lane knows the complaint.
   *
   * `formatted_vitals` IS published, and that is a change of source rather than of posture. It was
   * excluded while the only vitals available were the SESSION's NLP-extracted readings — state
   * that no longer exists by the time the handoff is read, so any value would have been stale or
   * invented. What is published now is the object the clinic MEASURED and the client sent at
   * `open`, persisted as a context item and readable for as long as the consultation is. So is
   * `formatted_previous_visits`, which used to be the builder's `''` for every consultation
   * whatever the client had sent.
   */
  private async handoffClinicalContext(consultation: ConsultationEntity): Promise<Record<string, unknown>> {
    // TASK-1004 D-3 — the same reader the realtime lane uses (column first, legacy marker after).
    const language = readSpokenLanguageMode(consultation);
    // TASK-1001 (owner decision 2026-09-23) — the OUTPUT language, for `language_name`, resolved for
    // the consultation's own tenant exactly as the realtime lane resolves it for the session.
    const outputLanguage = platformOutputLanguage(await this.resolvePlatformOutputLanguage(consultation.tenantId));
    const client = await clientClinicalContextReaderFor(this.contextItemRepository, this.secretsService).read(consultation.id);
    // TASK-1020 — the same read the realtime lane made at start, re-made from the row (the session is gone).
    const carry = await this.loadCarryContext(consultation.id, consultation);
    const shared = buildPreSummaryVariables({
      currentDepartment: await this.departmentNameOf(consultation.departmentId ?? null),
      // Derived exactly as `ensureSubstrateResolved` derives the session's own copy — TASK-951 D-3
      // included, so the value the durable lane's `n_visit` condition compares is the one the
      // realtime lane branched on. Reading the same row through the same two inputs is what keeps
      // the two lanes from disagreeing about which visit this is. `forConsultation` is pure.
      visitType: DEFAULT_VISIT_TYPE_SERVICE.forConsultation(consultation.tenantId, {
        isFollowUp: Boolean(consultation.parentConsultationId),
        recorded: readRecordedVisitType(consultation.metadata),
      }).key,
      language,
      // What the client stated at `open`, through the SAME builder the realtime lane uses, so the
      // two lanes cannot disagree about what an absent value means.
      vitals: client.vitals,
      previousVisits: client.previousVisits,
      testResults: carry.testResults,
    });
    return {
      ...shared,
      // TASK-1001 — the pair spelled exactly as `realtimeRunContext` spells it: `language_name` is
      // the note's OUTPUT language (the platform default), `language` the declared SOURCE tag.
      language_name: outputLanguage.name,
      language: (language ?? '').trim(),
      // The general-medicine templates' own name for the reading line the pre-summary list spells
      // `safe_vitals`; the realtime lane publishes both under the same rule.
      formatted_vitals: client.vitals ?? shared.safe_vitals,
      // TASK-1020 — the flag a prompt fragment's `when` reads on the durable finalize, published
      // whenever the row HAS a chain (the only case a same-day predecessor can exist). A first visit
      // publishes neither key — the handoff's pinned first-visit shape — and a fragment conditioned
      // on the flag is then excluded (`condition_error`), which selects exactly what `false` would.
      ...(consultation.parentConsultationId
        ? { same_day_prequel: carry.sameDayPrequel.hasSameDayPrequel, same_day_prequel_summary: carry.sameDayPrequel.summary }
        : {}),
    };
  }

  /**
   * The DNA half. `{}` only when there is no consultation row at all.
   *
   * TASK-1181 OD-14 (owner, 2026-11-18) — once the row is readable, BOTH text keys are always
   * present: `dna_style_text` and `dna_redaction_rules_text` bind `''` when a gate is off, nothing is
   * authored, or the read fails, instead of being omitted. An agent instruction binding either with
   * no `default("")` therefore renders rather than degrading with `prompt_variable_unresolved`. The
   * rule OBJECTS (`dna_redaction_rules`) and `dna_style_id` keep their absent-when-nothing posture:
   * `apply_redaction` runs only when rules are carried, and the id names a report that shaped the note.
   */
  private async resolveHandoffDnaContext(consultation: ConsultationEntity | null): Promise<Record<string, unknown>> {
    if (!consultation) return {};
    return { ...EMPTY_DNA_TEXTS, ...(await this.resolveDnaContextParts(consultation)) };
  }

  /** The DNA keys that apply for this consultation — none on every non-applying state. */
  private async resolveDnaContextParts(consultation: ConsultationEntity | null): Promise<Record<string, unknown>> {
    if (consultation && this.writingStyles) return this.resolveHandoffDnaContextThroughChain(consultation);
    const doctorId = consultation?.doctorId;
    if (!consultation || !doctorId || !this.dnaReportRepository || !this.secretsService) return {};
    try {
      const gateContext = { tenantId: consultation.tenantId, departmentId: consultation.departmentId ?? null, doctorId };
      // An unwired resolver is a COMPOSITION fact (the positional constructions in background
      // processors and legacy tests), not a degraded read, and it gates nothing — exactly as it
      // did for the style before this method learned the second gate.
      const [styleEnabled, redactionEnabled] = this.configResolver
        ? await Promise.all([
            this.configResolver.resolveEffectiveDnaStyleEnabled(gateContext).then((gate) => gate.effective),
            this.configResolver.resolveEffectiveDnaRedactionEnabled(gateContext).then((gate) => gate.effective),
          ])
        : [true, true];
      if (!styleEnabled && !redactionEnabled) return {};

      const report = await this.dnaReportRepository.findLatestForDoctor(doctorId);
      if (!report) return {};
      // ONE decrypt, two fields: the writing style and the doctor's redaction/rewrite rules are
      // stored on the same report, so both gates are answered by a single read.
      const { styleText, redactionRules } = await this.dnaReportRepository.decryptFieldsFromEntity(report, this.secretsService);
      const text = styleEnabled ? styleText?.trim() : undefined;
      const rules = redactionEnabled ? this.readHandoffRedactionRules(redactionRules, consultation.id) : [];
      return {
        // `dna_style_id` travels beside the text so the persisted `SummaryMeta.dnaWritingStyleId`
        // names the report that actually SHAPED the note — which is why it is part of the style
        // half and absent when nothing shaped it, not a general provenance stamp.
        ...(text ? { dna_style_text: text, dna_style_id: report.id } : {}),
        // ABSENT, never `[]`: the interpreter's finalize runs `apply_redaction` only when the
        // context carries rules, and an empty array would ask it to do nothing at some cost.
        // TASK-1034 R3 — the same rules as a prompt-readable list, so the finalizer is TOLD what
        // `apply_redaction` will enforce anyway (the deterministic pass stays the guarantee).
        ...(rules.length > 0 ? { dna_redaction_rules: rules, dna_redaction_rules_text: renderDnaRedactionRulesText(rules) } : {}),
      };
    } catch (error) {
      this.logger.warn({
        message: 'Effective DNA style/redaction could not be resolved for the live handoff — finalizing without either',
        consultationId: consultation.id,
        // TASK-1181 — the error NAME only: a decrypt or validation message can quote the input.
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return {};
    }
  }

  /**
   * TASK-1102 W4 (A1, AC-9) — the handoff's style text and rules from the tier chain (doctor +
   * department → doctor general → department house style → tenant house style), behind both
   * gates, so the durable finalize gets the profile the async harness prompt would use. ONE profile
   * supplies both halves. `dna_style_id` names a doctor report only (it is `SummaryMeta`'s
   * `dnaWritingStyleId`); a house style shapes the note without one. An unwired gate resolver gates
   * nothing, as on the path below. Logs ids only.
   */
  private async resolveHandoffDnaContextThroughChain(consultation: ConsultationEntity): Promise<Record<string, unknown>> {
    try {
      const chain = await resolveWritingStyleThroughChain(
        {
          configResolver: this.configResolver,
          writingStyles: this.writingStyles,
          dnaReportRepository: this.dnaReportRepository,
          houseStyleRepository: this.houseStyleRepository,
          secretsService: this.secretsService,
        },
        consultation,
        { unwiredGates: { styleOn: true, redactionOn: true } },
      );
      if (!chain) return {};
      const text = chain.style.styleText?.trim();
      const reportId = dnaStyleReportIdOf(chain.style);
      const rules = chain.redactionRules;
      return {
        ...(text ? { dna_style_text: text, ...(reportId ? { dna_style_id: reportId } : {}) } : {}),
        ...(rules.length > 0 ? { dna_redaction_rules: rules, dna_redaction_rules_text: renderDnaRedactionRulesText(rules as never) } : {}),
      };
    } catch (error) {
      this.logger.warn({
        message: 'Writing style could not be resolved for the live handoff — finalizing without style or rules',
        consultationId: consultation.id,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return {};
    }
  }

  /**
   * The doctor's redaction/rewrite rules, from the SAME decrypted report the writing style came
   * from, validated to the persisted `{ rules: [...] }` shape.
   *
   * Rule OBJECTS, not strings: the harness's `RedactionRule` is `extra="forbid"` over
   * `{ id, type, match, pattern, replacement?, note? }`, so that is what has to arrive.
   *
   * `[]` on absent or malformed, which mirrors `resolveRedactionRulesForHarness`'s documented
   * fail-SAFE on the legacy path: an unusable rule set must not cost the note the STYLE it would
   * otherwise have carried, and `apply_redaction` is the fail-CLOSED-to-FLAG authority once rules
   * are actually present.
   */
  private readHandoffRedactionRules(redactionRules: unknown, consultationId: string): Record<string, unknown>[] {
    if (!redactionRules) return [];
    try {
      return validateRedactionRuleSet(redactionRules).rules as unknown as Record<string, unknown>[];
    } catch (error) {
      this.logger.warn({
        message: 'DNA redaction rules could not be read for the live handoff — finalizing without them (the writing style is unaffected)',
        consultationId,
        // TASK-1181 — the error NAME only: a validation message can quote the rule being rejected.
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return [];
    }
  }

  /**
   * publish an INTERPRETER-produced summary snapshot onto this
   * service's own live-summary plane.
   *
   * ## Why this lives here and not in a service of its own
   *
   * `consultation:live-summary:{id}` and its `:last` snapshot key are this
   * class's surface. A second class publishing to them would duplicate the key
   * derivation and the TTL, and the first divergence would be a silent one —
   * a snapshot written under a key nothing reads. One owner per channel.
   *
   * ## Why the existing channel at all
   *
   * established that the harness has no way to deliver summary TEXT to
   * the gateway: of the 18 `/internal/harness/*` routes, the only text-accepting
   * write creates a `RAW_SUMMARY` ContextItem — the FINAL note, not a
   * mid-consultation snapshot. Publishing here instead means the existing SSE
   * route, `useArcaLiveSummary` and the existing console panel all light up with
   * zero new consumer surface.
   *
   * ## Two publishers on one plane — stated, not hidden
   *
   * When an interpreter graph governs a consultation, this service's own flush
   * loop may still be running (it is started by `recording/start`, independently
   * of the substrate decision), so both can publish here and the later write
   * wins the snapshot. That is acceptable for an EPHEMERAL UX plane — nothing
   * here is persisted per tick and the durable note is unaffected — but it is
   * not invisible: every payload carries `source`, so a consumer can always say
   * which engine produced what it is showing.
   *
   * Best-effort, like every sibling publish path: acks `{ ok: false }` rather
   * than throwing, because a feed hiccup must never fail an interpreter run.
   */
  async publishInterpreterSummary(consultationId: string, dto: HarnessLiveSummaryRequest): Promise<HarnessRealtimeDeliveryAck> {
    const payload: LiveSummaryEventDto = {
      consultationId,
      runningSummary: dto.runningSummary,
      sections: dto.sections ?? [],
      // The interpreter plane runs no NER pass of its own. `entities` is REQUIRED
      // on the DTO, so it is an empty array — never omitted, never fabricated.
      entities: [],
      source: dto.source,
      updatedAt: new Date().toISOString(),
    };

    // Absent optionals are OMITTED, never emitted as null: the harness client
    // prunes on its side and the payload should not reintroduce what it dropped.
    if (dto.nodeType !== undefined) payload.nodeType = dto.nodeType;
    if (dto.ordinal !== undefined) payload.ordinal = dto.ordinal;
    if (dto.total !== undefined) payload.total = dto.total;

    const stats = this.interpreterStats(dto);
    if (stats) payload.metadata = { stats };

    try {
      const serialized = JSON.stringify(payload);
      await this.cacheService.setex(this.snapshotKey(consultationId), this.SNAPSHOT_TTL, serialized);
      await this.cacheService.publish(this.channel(consultationId), serialized);
      this.logger.debug({ message: 'Interpreter live summary published', consultationId, nodeType: dto.nodeType });
      return { ok: true };
    } catch (error) {
      this.logger.warn({
        message: 'Failed to publish interpreter live summary (best-effort — the interpreter run is unaffected)',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { ok: false };
    }
  }

  /**
   * The generation-provenance block, in the snake_case shape the console already
   * reads for flush-loop payloads. `null` when the publish carried none of the
   * three — an empty `metadata.stats` would read as "the engine reported
   * nothing", which is different from "the caller sent nothing".
   */
  private interpreterStats(dto: HarnessLiveSummaryRequest): LiveSummaryStatsDto | null {
    if (dto.provider === undefined && dto.model === undefined && dto.taskKey === undefined) return null;
    const stats: LiveSummaryStatsDto = {};
    if (dto.provider !== undefined) stats.provider = dto.provider;
    if (dto.model !== undefined) stats.model = dto.model;
    if (dto.taskKey !== undefined) stats.task_key = dto.taskKey;
    return stats;
  }

  private emptyPayload(consultationId: string): LiveSummaryEventDto {
    return { consultationId, runningSummary: '', sections: [], entities: [], updatedAt: new Date().toISOString() };
  }

  private async safePublish(consultationId: string, payload: LiveSummaryEventDto): Promise<void> {
    const serialized = JSON.stringify(payload);
    try {
      await this.cacheService.setex(this.snapshotKey(consultationId), this.SNAPSHOT_TTL, serialized);
      await this.cacheService.publish(this.channel(consultationId), serialized);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to publish live summary snapshot',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Publish a raw message to a channel (control signals) without touching the snapshot cache. */
  private async safeChannelPublish(channel: string, message: string): Promise<void> {
    try {
      await this.cacheService.publish(channel, message);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to publish control message',
        channel,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // ------------------------------------------------------------------
  // Admin live console: per-session stats in Redis
  // ------------------------------------------------------------------

  private statsKey(consultationId: string): string {
    return `${this.STATS_PREFIX}${consultationId}`;
  }

  private activeSetKey(tenantId: string): string {
    return `${this.ACTIVE_SET_PREFIX}${tenantId}`;
  }

  /**
   * Mirror the per-flush PHI-safe metrics into Redis so the admin live console
   * can observe the (possibly cross-instance) session: a TTL-refreshed
   * `live-doc:stats:{consultationId}` snapshot plus membership in the
   * `live-doc:active:{tenantId}` set. Best-effort — a Redis hiccup never breaks
   * the flush.
   */
  private async publishStats(
    session: LiveSession,
    metrics: {
      generation: number;
      textLatencyMs: number;
      nlpLatencyMs: number;
      textFailed: boolean;
      nlpFailed: boolean;
      entityCount: number;
      sectionCount: number;
      summaryChars: number;
      /** TASK-891 B4 — the lane's non-success node outcomes for this flush (empty on the legacy engine). */
      nodeDegrades?: LiveDocNodeDegradeResponse[];
      /** TASK-939 R7 — the accumulation metrics. See `LiveDocSessionStatsResponse` for what each means. */
      noteChurnChars: number;
      turnSectionsAppended: number;
      turnSectionsRewritten: number;
      turnRefusedRewrites: number;
      turnDegraded: boolean;
      /** TASK-946 D6 — this flush produced no note. See `LiveDocSessionStatsResponse`. */
      flushFailed: boolean;
      /**
       * TASK-946 D6 — the PHI-safe code from `degrade-codes.ts`; absent on a healthy flush.
       *
       * TASK-1001 (OD-6) — it is no longer only a failure code. On a flush that SUCCEEDED it may
       * carry `repetition_pressure`, which says the note exists but the generation spent the turn
       * restating it. `flushFailed` is the field that distinguishes the two, and it always has
       * been; reading this one alone never told a consumer whether there was a note.
       */
      degradeReason?: string;
    },
  ): Promise<void> {
    const snapshot: LiveDocSessionStatsResponse = {
      consultationId: session.consultationId,
      tenantId: session.tenantId,
      sessionId: session.sessionId,
      startedAt: new Date(session.startedAt).toISOString(),
      lastUpdatedAt: new Date().toISOString(),
      flushCount: session.flushCount,
      generation: metrics.generation,
      textLatencyMs: metrics.textLatencyMs,
      nlpLatencyMs: metrics.nlpLatencyMs,
      textFailed: metrics.textFailed,
      nlpFailed: metrics.nlpFailed,
      staleDropCount: session.staleDropCount,
      entityCount: metrics.entityCount,
      sectionCount: metrics.sectionCount,
      summaryChars: metrics.summaryChars,
      noteChurnChars: metrics.noteChurnChars,
      turnSectionsAppended: metrics.turnSectionsAppended,
      turnSectionsRewritten: metrics.turnSectionsRewritten,
      turnRefusedRewrites: metrics.turnRefusedRewrites,
      turnDegraded: metrics.turnDegraded,
      flushFailed: metrics.flushFailed,
      // Absent, never `''`: a reason exists exactly when something went wrong.
      ...(metrics.degradeReason ? { degradeReason: metrics.degradeReason } : {}),
      // Omitted entirely when nothing degraded, so a healthy session's snapshot keeps the
      // shape it had before B4.
      ...(metrics.nodeDegrades && metrics.nodeDegrades.length > 0 ? { nodeDegrades: metrics.nodeDegrades } : {}),
    };

    try {
      await this.cacheService.setex(this.statsKey(session.consultationId), this.realtimeBudgets.statsTtlSec, JSON.stringify(snapshot));
      await this.cacheService.sadd(this.activeSetKey(session.tenantId), session.consultationId);
      // Backstop crash cleanup: a fully-dead tenant set expires on its own.
      await this.cacheService.expire(this.activeSetKey(session.tenantId), this.realtimeBudgets.statsTtlSec);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to publish live-doc session stats',
        consultationId: session.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Drop the pre-summary late-join replay at the end of a session.
   *
   * Best-effort, like every other teardown write here: failing to clear a transient replay key
   * must never fail the clinician's stop. The worst case if it does is what the TTL already
   * bounds — one stale replay, for at most an hour.
   */
  private async clearPreSummary(consultationId: string): Promise<void> {
    try {
      await this.cacheService.del(this.preSummaryKey(consultationId));
    } catch (error) {
      this.logger.warn({
        message: 'Failed to clear the pre-summary replay key on stop',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Remove a session from the admin live view (stats snapshot + active-set member). */
  private async clearStats(consultationId: string, tenantId?: string): Promise<void> {
    try {
      await this.cacheService.del(this.statsKey(consultationId));
      if (tenantId) {
        await this.cacheService.srem(this.activeSetKey(tenantId), consultationId);
      }
    } catch (error) {
      this.logger.warn({
        message: 'Failed to clear live-doc session stats',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private parseStatsSnapshot(raw: string): LiveDocSessionStatsResponse | null {
    try {
      const parsed = JSON.parse(raw) as Partial<LiveDocSessionStatsResponse>;
      if (parsed && typeof parsed.consultationId === 'string' && typeof parsed.tenantId === 'string') {
        return parsed as LiveDocSessionStatsResponse;
      }
    } catch {
      /* corrupt snapshot — treat as absent */
    }
    return null;
  }

  /**
   * List the tenant's active live-documentation sessions with their latest
   * stats. Reads the `live-doc:active:{tenantId}`
   * set then enriches each member from its stats snapshot; members whose
   * snapshot has expired (crash / long silence) are self-healed out of the set.
   * Tenant-isolated: a snapshot whose `tenantId` does not match is skipped.
   */
  async getActiveSessions(tenantId: string): Promise<LiveDocSessionsListResponse> {
    const ids = await this.cacheService.smembers(this.activeSetKey(tenantId));
    const items: LiveDocSessionStatsResponse[] = [];
    for (const consultationId of ids) {
      const raw = await this.cacheService.get(this.statsKey(consultationId));
      if (!raw) {
        await this.cacheService.srem(this.activeSetKey(tenantId), consultationId);
        continue;
      }
      const parsed = this.parseStatsSnapshot(raw);
      if (parsed && parsed.tenantId === tenantId) {
        items.push(parsed);
      }
    }
    return { items, total: items.length };
  }

  /**
   * Read one session's stats. Tenant-isolated: returns `null`
   * when the snapshot is absent or belongs to another tenant, so a tenant admin
   * cannot read another tenant's session by guessing a consultation id.
   */
  async getSessionStats(tenantId: string, consultationId: string): Promise<LiveDocSessionStatsResponse | null> {
    const raw = await this.cacheService.get(this.statsKey(consultationId));
    if (!raw) return null;
    const parsed = this.parseStatsSnapshot(raw);
    if (!parsed || parsed.tenantId !== tenantId) return null;
    return parsed;
  }

  // ------------------------------------------------------------------
  // Runtime kill-switch (env default + Redis override)
  // ------------------------------------------------------------------

  /** Effective enabled state: runtime override when set, else the env default. */
  private isEngineEnabled(): boolean {
    return this.engineEnabledOverride ?? this.enabled;
  }

  /** Re-read the Redis override into the in-memory mirror. Missing key → no override. */
  private async refreshEngineOverride(): Promise<void> {
    try {
      const raw = await this.cacheService.get(this.CONFIG_ENABLED_KEY);
      if (!raw) {
        this.engineEnabledOverride = null;
        this.engineConfigUpdatedAt = null;
        this.engineConfigUpdatedBy = null;
        return;
      }
      this.applyEngineConfigMessage(raw);
    } catch {
      /* keep the current mirror on a transient Redis error */
    }
  }

  /** Apply a kill-switch config record (from Redis read or the control channel) to the mirror. */
  private applyEngineConfigMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as { enabled?: unknown; updatedAt?: unknown; updatedBy?: unknown };
      if (typeof parsed?.enabled === 'boolean') {
        this.engineEnabledOverride = parsed.enabled;
        this.engineConfigUpdatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : this.engineConfigUpdatedAt;
        this.engineConfigUpdatedBy = typeof parsed.updatedBy === 'string' ? parsed.updatedBy : null;
      }
    } catch {
      /* ignore corrupt config payloads */
    }
  }

  /** Read the effective live-engine config / kill-switch. */
  async getEngineConfig(): Promise<LiveDocEngineConfigResponse> {
    await this.refreshEngineOverride();
    return {
      enabled: this.isEngineEnabled(),
      envDefault: this.enabled,
      source: this.engineEnabledOverride === null ? 'env-default' : 'redis-override',
      updatedAt: this.engineConfigUpdatedAt ?? undefined,
      updatedBy: this.engineConfigUpdatedBy ?? undefined,
      // the effective agentic.context.* knobs the loop reads.
      contextSettings: {
        'liveDelta.maxChars': this.lastAgenticContext.liveDeltaMaxChars,
        'liveFlush.segmentThreshold': this.lastAgenticContext.segmentThreshold,
        'liveFlush.idleMs': this.lastAgenticContext.idleMs,
        'transcript.mode': this.lastAgenticContext.transcriptMode,
        'tokenBudget.perRun': this.lastAgenticContext.tokenBudgetPerRun,
      },
    };
  }

  /**
   * Toggle the runtime kill-switch. Persists a Redis override
   * (survives restart), updates the in-memory mirror so the effect is immediate
   * on this instance, and fans the change out on the control channel so other
   * instances pick it up — no restart required.
   */
  async setEngineEnabled(enabled: boolean, actor?: { userId?: string | null; reason?: string }): Promise<LiveDocEngineConfigResponse> {
    // TASK-1057 — refuse BEFORE the switch moves; the stamp rides the persisted record + the audit line.
    const confirmation = this.confirmations?.assert('harnessLiveConfig.update', { value: actor?.reason });
    const updatedAt = new Date().toISOString();
    const updatedBy = actor?.userId ?? null;
    const record = { enabled, updatedAt, updatedBy, reason: actor?.reason ?? null, ...(confirmation ? { confirmation } : {}) };

    try {
      await this.cacheService.set(this.CONFIG_ENABLED_KEY, JSON.stringify(record));
    } catch (error) {
      this.logger.warn({ message: 'Failed to persist live-doc kill-switch override', error: error instanceof Error ? error.message : String(error) });
    }

    this.engineEnabledOverride = enabled;
    this.engineConfigUpdatedAt = updatedAt;
    this.engineConfigUpdatedBy = updatedBy;
    await this.safeChannelPublish(this.CONFIG_CONTROL_CHANNEL, JSON.stringify(record));

    this.logger.warn({ message: 'Live documentation engine kill-switch updated', enabled, updatedBy, reason: actor?.reason ?? null, confirmation });

    // TASK-1057 — forced audit row carrying the confirmation stamp even when no reason was required.
    // Direct emit (this service is not a BaseService); a platform kill-switch with no CLS tenant is SYSTEM.
    this.eventEmitter?.emit(SysEventType.ResourceUpdated, {
      responsibleEntityId: updatedBy ?? undefined,
      resourceType: ResourceType.HarnessLiveConfig,
      tenantId: this.cls?.get('tenantId') || SYSTEM_TENANT_ID,
      forceAuditLog: true,
      data: { action: 'harnessLiveConfig.update', enabled, reason: actor?.reason ?? null, ...(confirmation ? { confirmation } : {}) },
    });

    return {
      enabled,
      envDefault: this.enabled,
      source: 'redis-override',
      updatedAt,
      updatedBy: updatedBy ?? undefined,
    };
  }
}

/**
 * Both halves of an augmented pair (TASK-959 §6.3), each carrying the same stamped dimensions —
 * the platform CPU leg of a BYOK call is the same product activity, screened the same way, as
 * the tokens beside it. A non-BYOK pair flattens to the one batch it always was.
 */
function usageBatches(pair: ComputeAugmentedBatch | null, attributes: UsageAttributes, sessionId?: string | null): UsageEventBatchInput[] {
  if (!pair) return [];
  const halves = pair.platformBatch ? [pair.batch, pair.platformBatch] : [pair.batch];
  return halves.map((batch) => {
    const withAttributes = withUsageAttributes(batch, attributes) ?? batch;
    // TASK-999 (D-2(c)) — WHICH live session spent this. `buildLlmUsageBatches`
    // knows nothing about it (it belongs to the session, not to the provider
    // call), so it is stamped on `common` afterwards — the shape
    // `DnaWritingStyleProcessor.stampJob` already uses for its job id. Omitted
    // rather than nulled when there is no session, so a row from a path that
    // has none stays byte-identical to what it always emitted.
    if (!sessionId) return withAttributes;
    return { ...withAttributes, common: { ...withAttributes.common, sessionId } };
  });
}

/** TASK-1102 — whether a frozen template came through the resolver (it then carries its provenance). */
function isResolvedConsultationTemplate(template: ResolvedDocumentTemplate): template is ResolvedConsultationTemplate {
  return 'resolvedFrom' in template && 'resolvedVia' in template;
}
