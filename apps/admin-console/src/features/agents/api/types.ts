/**
 * TASK-863 — wire types for `/admin/agents/**`, `/admin/agent-assignments/**` and the
 * registry/template pickers the create wizard needs. Mirrors the gateway DTOs
 * (`packages/applications/src/services/agent/dto`, `agent-assignment/dto`).
 */
import type { RunCostEstimate, RunMetrics } from '@/shared/run-metrics';

export type AgentTask = 'SPEECH_TO_TEXT' | 'TEXT_GENERATION' | 'TEXT_TO_SPEECH' | 'NAMED_ENTITY_RECOGNITION';
export type AgentStatus = 'DRAFT' | 'VALIDATED' | 'PUBLISHED' | 'DEPRECATED';
export type AgentAssignmentScope = 'TENANT' | 'DEPARTMENT' | 'DOCTOR';

export const AGENT_TASKS: readonly AgentTask[] = ['SPEECH_TO_TEXT', 'TEXT_GENERATION', 'TEXT_TO_SPEECH', 'NAMED_ENTITY_RECOGNITION'];

export const AGENT_TASK_LABEL: Record<AgentTask, string> = {
  SPEECH_TO_TEXT: 'Speech-to-text',
  TEXT_GENERATION: 'Text generation',
  TEXT_TO_SPEECH: 'Text-to-speech',
  NAMED_ENTITY_RECOGNITION: 'Named entity recognition',
};

/** The registry `AiModel.taskType` a model must carry to back each agent task (AGENT_TASK_MODEL_TASK_TYPE). */
export const AGENT_TASK_MODEL_TASK_TYPE: Record<AgentTask, string> = {
  SPEECH_TO_TEXT: 'AUTOMATIC_SPEECH_RECOGNITION',
  TEXT_GENERATION: 'TEXT_GENERATION',
  TEXT_TO_SPEECH: 'TEXT_TO_SPEECH',
  NAMED_ENTITY_RECOGNITION: 'TOKEN_CLASSIFICATION',
};

export interface AgentFallback {
  priority: number;
  modelId: string;
  modelSlug?: string | null;
  enabled: boolean;
}

/** TASK-1087 — one entry of the ordered fallback chain as the write routes take it. */
export interface AgentFallbackEntry {
  modelId: string;
  enabled: boolean;
}

export interface AgentFinding {
  severity: 'ERROR' | 'WARNING';
  code: string;
  path: string;
  message: string;
}

export interface EffectiveContextSchema {
  id: string;
  versionNumber: number;
  inheritedFrom: 'agent' | 'workflow';
}

export interface AgentValidationReport {
  checkedAt: string;
  blocking: boolean;
  findings: AgentFinding[];
}

/**
 * TASK-890 §3.3 — a bound instruction variable is either a literal, or a path resolved from the
 * render scope (`context.*`, `trigger.*`, `input.*`, `vars.*`, `nodes.<id>.*`) BEFORE the
 * bare-name overlay. Exactly one of the two is set.
 */
export interface AgentPromptVariableBinding {
  value?: unknown;
  path?: string;
}

/** `Agent.instruction` for a TEXT_GENERATION agent bound to an approved prompt template. */
export interface TemplateInstruction {
  promptTemplateId: string;
  /** Pin a specific approved version; omitted ⇒ "follow the template's own approved version". */
  promptVersionNumber?: number | null;
  variables?: Record<string, AgentPromptVariableBinding>;
}

/**
 * TASK-947 §4.1 — the third TEXT_GENERATION instruction form: an ordered list of prompt
 * fragments, each a template reference or an inline body, each with an optional CEL `when`
 * condition (absent ⇒ always included — the "base"). Mirrors
 * `packages/workflow-contract/src/agent-schemas.ts` (`Fragment`); this console feature
 * hand-writes its own minimal type guards below rather than importing the not-yet-shipped
 * `@arcaai/workflow-contract` helpers (`isCompositeInstruction` etc. land in a later lane —
 * ticket §4.2 OD-13).
 */
export interface PromptFragment {
  key: string;
  promptTemplateId?: string;
  systemPrompt?: string;
  /** Only meaningful together with `promptTemplateId`; absent ⇒ follow the template's own approved version. */
  promptVersionNumber?: number;
  /** CEL string, ≤ 2,000 chars. Absent ⇒ always included. */
  when?: string;
}

/** `Agent.instruction` for a TEXT_GENERATION agent composed from an ordered fragment list. */
export interface CompositeInstruction {
  fragments: PromptFragment[];
  variables?: Record<string, AgentPromptVariableBinding>;
}

/** The 2-48 char `^[a-z0-9_]+$` handle a fragment key must match, unique within the list (agent-schemas.ts `KEY_PATTERN`). */
export const FRAGMENT_KEY_PATTERN = /^[a-z0-9_]{2,48}$/;
export const MIN_FRAGMENTS = 1;
export const MAX_FRAGMENTS = 16;
export const FRAGMENT_WHEN_MAX_LENGTH = 2000;

export type InstructionForm = 'template' | 'inline' | 'fragments' | 'none';

function isFragmentArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** Which of the three mutually exclusive TEXT_GENERATION instruction shapes a raw instruction is. */
export function instructionForm(instruction: Record<string, unknown> | null | undefined): InstructionForm {
  if (!instruction) return 'none';
  if (isFragmentArray(instruction.fragments)) return 'fragments';
  if (typeof instruction.promptTemplateId === 'string') return 'template';
  if (typeof instruction.systemPrompt === 'string') return 'inline';
  return 'none';
}

/** One fragment out of a raw, possibly-malformed value — `null` when it does not even carry a `key`. */
function toPromptFragment(value: unknown): PromptFragment | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.key !== 'string') return null;
  const fragment: PromptFragment = { key: record.key };
  if (typeof record.promptTemplateId === 'string') fragment.promptTemplateId = record.promptTemplateId;
  if (typeof record.systemPrompt === 'string') fragment.systemPrompt = record.systemPrompt;
  if (typeof record.promptVersionNumber === 'number') fragment.promptVersionNumber = record.promptVersionNumber;
  if (typeof record.when === 'string') fragment.when = record.when;
  return fragment;
}

/** The fragment list of a composite instruction, in authored order; `[]` for any other form or malformed input. */
export function readFragments(instruction: Record<string, unknown> | null | undefined): PromptFragment[] {
  if (!instruction || !isFragmentArray(instruction.fragments)) return [];
  return instruction.fragments.map(toPromptFragment).filter((fragment): fragment is PromptFragment => fragment !== null);
}

export interface Agent {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  description: string | null;
  task: AgentTask;
  versionNumber: number;
  parentVersionId: string | null;
  /** TASK-884 — the version this row was CLONED or SYNCED from; `sourceTenantId === SYSTEM` names a platform-origin clone. */
  sourceAgentId: string | null;
  sourceTenantId: string | null;
  sourceSlug: string | null;
  sourceVersionNumber: number | null;
  status: AgentStatus;
  isActive: boolean;
  /**
   * TASK-974 §4.7 (D-1) — a platform service agent (`PLATFORM_HIDDEN_AGENTS`, e.g. the DNA
   * writing-style analyst): one SYSTEM row serving every tenant, never cloned, never listed or
   * invokable on the business plane. Present only on admin surfaces so the console can label it;
   * absent/`false` for every ordinary tenant-owned agent.
   */
  hidden?: boolean;
  modelId: string;
  /** TASK-890 §3.4 — the tenant context schema this agent pins; `null` ⇒ none bound. */
  contextSchemaId: string | null;
  /** The pinned schema VERSION; `null` ⇒ follow the schema's own pin. */
  contextSchemaVersionNumber: number | null;
  /**
   * The schema `{{context.*}}` actually resolves against: the agent's own, or — when it binds none
   * and a workflow node binds it — that workflow's trigger schema. Optional: an older gateway
   * does not send it, and the console then falls back to `contextSchemaId`.
   */
  effectiveContextSchema?: EffectiveContextSchema | null;
  modelSlug: string | null;
  fallbacks: AgentFallback[];
  instruction: Record<string, unknown> | null;
  parameters: Record<string, unknown> | null;
  inputSchema: Record<string, unknown> | null;
  outputSchema: Record<string, unknown> | null;
  tools: Array<Record<string, unknown>> | null;
  compiledConfig: Record<string, unknown> | null;
  compiledConfigChecksum: string | null;
  /** TASK-1094 M9 — placeholder paths an invocation must supply (recomputed for older artifacts). */
  requiredVariables?: string[];
  validationReport: AgentValidationReport | null;
  validatedAt: string | null;
  publishedAt: string | null;
  deprecatedAt: string | null;
  resourceStatus: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
  /** Display names for the two ids above, when the gateway resolves them (C-16: show a username, not a UUID). */
  createdByName?: string | null;
  updatedByName?: string | null;
  version: number;
  /**
   * TASK-1080 C1 #30 — advisory warnings a WRITE answers with (TASK-1004 §4.5: a spoken-language
   * mode the SPEECH_TO_TEXT agent's primary engine serves only partially, or not at all). The write
   * has already succeeded; present only when there is something to say.
   */
  warnings?: AgentLanguageWarning[];
}

/** TASK-1080 C1 #30 — `LanguageCapabilityWarningResponse`. */
export interface AgentLanguageWarning {
  code: 'LANGUAGE_MODE_DEGRADED' | 'LANGUAGE_MODE_UNSUPPORTED' | string;
  agentSlug: string;
  mode: string;
  engine: string;
  level: 'degraded' | 'unsupported' | string;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// TASK-1080 C1 — the business-plane test of a PUBLISHED agent (`/agents/{slug}/…`).
// ---------------------------------------------------------------------------------------------

/** One entity of a NAMED_ENTITY_RECOGNITION answer (the default output schema). */
export interface AgentNerEntity {
  text: string;
  label: string;
  start: number;
  end: number;
  score?: number | null;
}

/** `POST agents/{slug}/invocations` (blocking) — the TEXT and NER envelopes share one shape. */
export interface AgentInvocationResponse {
  agentSlug: string;
  agentVersionId: string;
  output: { text?: string; entities?: AgentNerEntity[] } & Record<string, unknown>;
  provider: string | null;
  model: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null } | null;
  promptFragments?: { selected: string[] } | null;
  /** TASK-1083 — server-measured latency / tokens / cost estimate; absent from an older gateway. */
  metrics?: RunMetrics | null;
}

/** `POST media` (201). */
export interface MediaUploadResult {
  mediaId: string;
  mime: string;
  sizeBytes: number;
  sha256?: string;
}

/** `POST agents/{slug}/transcriptions` (201) — the job, never the transcript. */
export interface AgentTranscriptionStart {
  id: string;
  status: string;
  agentSlug: string;
  agentVersionId: string;
  sseUrl: string;
}

export type AgentTranscriptionJobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'DEAD';

/** The fields of `GET audio/transcription-jobs/:id` the test reads. */
export interface AgentTranscriptionJob {
  id: string;
  status: AgentTranscriptionJobStatus;
  progress: number;
  queuedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  resultText?: string | null;
  errorMessage?: string | null;
  errorCode?: string | null;
}

export const TERMINAL_TRANSCRIPTION_STATUSES: readonly AgentTranscriptionJobStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED', 'DEAD'];

/** `GET admin/agents/{slug}/versions/{n}/usage` — published workflows that PIN this version. */
export interface AgentVersionUsage {
  count: number;
  publishedWorkflows: Array<{ slug: string; versionNumber: number; isActive: boolean }>;
}

export interface CreateAgentRequest {
  slug: string;
  name: string;
  description?: string;
  task: AgentTask;
  modelId: string;
  /** TASK-890 §3.4 — pin one of THIS tenant's consultation context schemas; frozen at publish. */
  contextSchemaId?: string | null;
  contextSchemaVersionNumber?: number | null;
  /** Ordered chain with a per-entry switch (replaces the deprecated `fallbackModelIds`). */
  fallbacks?: AgentFallbackEntry[];
  instruction?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  tools?: Array<Record<string, unknown>>;
  tags?: string[];
}

export interface UpdateAgentRequest {
  name?: string;
  description?: string;
  modelId?: string;
  contextSchemaId?: string | null;
  contextSchemaVersionNumber?: number | null;
  fallbacks?: AgentFallbackEntry[];
  instruction?: Record<string, unknown>;
  parameters?: Record<string, unknown>;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  tools?: Array<Record<string, unknown>>;
  tags?: string[];
  expectedVersion?: number;
}

export interface PublishAgentRequest {
  activate?: boolean;
}

export interface NewAgentVersionRequest {
  slug?: string;
  name?: string;
  description?: string;
}

/** A gateway 400 on create/validate/publish carries the coded findings. */
export interface AgentProblemBody {
  message?: string;
  code?: string;
  findings?: AgentFinding[];
}

export interface AgentAssignment {
  id: string;
  tenantId: string;
  scope: AgentAssignmentScope;
  scopeId: string | null;
  task: AgentTask;
  agentSlug: string;
  /** TASK-884 — the canonical selector qualifying this assignment; empty = the tier's unqualified row. */
  selectorTags: string[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface UpsertAgentAssignmentRequest {
  scope: AgentAssignmentScope;
  scopeId?: string | null;
  task: AgentTask;
  agentSlug: string;
  /**
   * TASK-884 — the `key:value` selector this assignment is qualified by. It is part of the
   * row's IDENTITY, not one of its fields: changing it addresses a DIFFERENT assignment.
   */
  selectorTags?: string[];
  reason?: string;
  expectedVersion?: number;
}

/** TASK-884 — the portable bundle `GET admin/agents/{slug}/export` returns. */
export interface AgentBundle {
  kind: string;
  schemaVersion: number;
  exportedAt: string;
  source: { tenantKind: 'system' | 'global' | 'tenant'; slug: string; version: number };
  payload: Record<string, unknown> & { notes?: string[] };
}

export interface CloneAgentRequest {
  newSlug: string;
  name?: string;
  description?: string;
  sourceVersionNumber?: number;
  tenantId?: string;
  tags?: string[];
}

export interface ImportAgentRequest {
  bundle: Record<string, unknown>;
  slug?: string;
  name?: string;
}

/**
 * TASK-890 §3.8 — the draft-agent test bench (`POST admin/agents/:id/test` + `:id/test/finalize`).
 * Mirrors `TestAgentRequest` / `AgentTestAckResponse` / `AgentTestResultResponse`
 * (`packages/applications/src/services/agent/dto`).
 */
export interface FinalizeAgentTestRequest {
  taskId: string;
}

export interface TestAgentRequest {
  input?: Record<string, unknown>;
  variables?: Record<string, unknown>;
  context?: Record<string, unknown>;
  provider?: string;
  model?: string;
  /** Default `true` — a dry run generates nothing and meters nothing. */
  dryRun?: boolean;
}

export interface AgentTestTarget {
  provider: string;
  model: string;
  fundingTier: 'platform' | 'tenant';
  source: 'row' | 'override';
}

/** TASK-947 §3 OD-11 — which fragments of a composite instruction ran. Keys only, never a condition string or a fragment body (no PHI-bearing text in telemetry). */
export interface AgentTestAckExcludedFragment {
  key: string;
  reason: 'condition_false' | 'condition_error';
  detail?: string;
}

export interface AgentTestAckComposition {
  selected: string[];
  excluded: AgentTestAckExcludedFragment[];
}

export interface AgentTestAck {
  mode: 'dry-run' | 'stream';
  findings: AgentFinding[];
  assembledSystemPrompt: string | null;
  assembledUserPrompt: string;
  resolved: AgentTestTarget;
  /** TASK-947 — present only when the instruction is the fragments form; absent ⇒ render nothing extra. */
  composition?: AgentTestAckComposition;
  /** Stream mode only. */
  taskId?: string;
  streamUrl?: string;
}

export interface AgentTestUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AgentTestResult {
  output: string;
  provider: string;
  model: string;
  usage: AgentTestUsage | null;
  /** TASK-1083 — server-measured latency / first token / tokens / cost estimate; absent from an older gateway. */
  runMetrics?: RunMetrics | null;
}

export interface Department {
  id: string;
  name: string;
}

// ---------------------------------------------------------------------------
// TASK-965 (OD-965-3) — the LINEAGE projection: one row per slug, not per version
// ---------------------------------------------------------------------------

/**
 * `GET admin/agents` answers one row per VERSION. That is the right shape for a Versions tab and
 * the wrong shape for a list: one agent with four versions rendered as four near-identical rows,
 * every count counted versions where it meant agents, and a page boundary could split a lineage
 * (AG-13/AG-14). `GET admin/agents/lineages` is the list shape — the active pointer, the open
 * draft, the counts and what the slug serves, folded into one row, paginated by LINEAGE.
 *
 * Mirrors `packages/applications/src/services/agent/dto/agent-lineage.response.ts`.
 */
export interface AgentLineageActive {
  id: string;
  versionNumber: number;
  publishedAt: string | null;
  /** `updatedBy`, stamped by publish. */
  publishedBy: string | null;
  modelSlug: string | null;
  compiledConfigChecksum: string | null;
}

/** The newest OPEN version — what "Continue draft vM" continues. `null` when none is open. */
export interface AgentLineageDraft {
  id: string;
  versionNumber: number;
  status: 'DRAFT' | 'VALIDATED';
  updatedAt: string;
}

/**
 * What this SLUG serves. The assignment is per-SLUG, never per-version (AG-15): a DRAFT v4 of an
 * assigned slug serves nothing, and the old drawer badged it "Tenant default" anyway.
 */
export interface AgentLineageAssignment {
  tenantDefault: boolean;
  departmentCount: number;
  selectorCount: number;
  /** TASK-1157 — distinct published workflows that run this slug in a step. Optional: an older gateway omits it. */
  workflowCount?: number;
}

/** Reference-set provenance — a SYSTEM `sourceTenantId` is the "Platform origin" badge. */
export interface AgentLineageOrigin {
  sourceTenantId: string | null;
  sourceSlug: string | null;
}

export interface AgentLineage {
  slug: string;
  /** The ACTIVE version's name, or the newest version's when nothing is active. */
  name: string;
  task: AgentTask;
  /** Live (non-deleted) version rows in this lineage. */
  versionCount: number;
  latestVersionNumber: number;
  deprecatedCount: number;
  active: AgentLineageActive | null;
  draft: AgentLineageDraft | null;
  assignment: AgentLineageAssignment;
  origin: AgentLineageOrigin;
  tags: string[];
  /** The newest touch anywhere in the lineage. */
  updatedAt: string;
  /**
   * TASK-974 D-1 — a platform service agent (`dna-writing-style-analyst`): one SYSTEM row the
   * business plane never lists. Admin surfaces render it flagged, never as a tenant's own lineage.
   */
  hidden?: boolean;
  /** TASK-1094 M11 — true on rows listed with `archived=true`. */
  archived?: boolean;
}

/** TASK-1094 M11 (OD-1) — `POST admin/agents/:slug/{archive,restore}`. */
export interface AgentArchiveResult {
  slug: string;
  archived: boolean;
  versionCount: number;
}

/** The `blockers` of a 409 `AGENT_IN_USE` archive refusal. */
export interface AgentArchiveBlockers {
  assignments: Array<{ scope: string; scopeId: string | null; task: string; selectorKey: string | null }>;
  workflows: Array<{ slug: string; versionNumber: number }>;
}

// ---------------------------------------------------------------------------------------------
// TASK-1086 — the agent run history (`GET admin/agents/:slug/runs[/:runId]`).
// ---------------------------------------------------------------------------------------------

export const AGENT_RUN_STATUSES = ['RUNNING', 'COMPLETED', 'FAILED', 'CANCELED', 'TIMED_OUT'] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];
/** `test` — a console test panel's run; `real` — every other caller. */
export type AgentRunKind = 'test' | 'real';
export type AgentRunGuardrailOutcome = 'passed' | 'warned' | 'blocked';

export interface AgentRunCaller {
  type: 'user' | 'apiKey' | 'serviceAccount';
  id: string;
  displayName: string | null;
}

/** One row of the history — never the input or output (those are on the detail, masked). */
export interface AgentRunHistoryItem {
  runId: string;
  at: string;
  endedAt: string | null;
  kind: AgentRunKind;
  /** `run` — `POST /agents/{slug}/runs`; `invocation` — `POST /agents/{slug}/invocations`. */
  source: 'run' | 'invocation';
  task: string | null;
  versionNumber: number;
  status: AgentRunStatus;
  errorCode: string | null;
  latencyMs: number | null;
  ttftMs: number | null;
  tokens: { input: number | null; output: number | null } | null;
  costEstimate: RunCostEstimate | null;
  provider: string | null;
  model: string | null;
  guardrailOutcome: AgentRunGuardrailOutcome | null;
  caller: AgentRunCaller | null;
}

export interface AgentRunHistoryPage {
  data: AgentRunHistoryItem[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface AgentRunHistoryFilters {
  status?: AgentRunStatus;
  kind?: AgentRunKind;
}

export interface AgentRunDetail extends AgentRunHistoryItem {
  agentVersionId: string;
  /** True unless the read asked `reveal=true` — the values are then placeholders keeping only structure and lengths. */
  masked: boolean;
  /** `expired` — removed by the result-retention window; `absent` — never recorded (older than the run history). */
  payload: 'present' | 'expired' | 'absent';
  input: unknown;
  output: unknown;
  guardrail: { outcome: AgentRunGuardrailOutcome; code: string | null; notices: unknown[] } | null;
}

// ---------------------------------------------------------------------------------------------
// TASK-1114 OD-5 — an agent RUN on the business plane (`POST agents/:slug/runs`), the Agent
// Studio's Live transport. Shapes mirror `apps/api/src/modules/agent/agent.controller.ts`
// (`AgentRunStartResponse`, `AgentRunStatusResponse`, the cancel answer).
// ---------------------------------------------------------------------------------------------

export interface AgentRunLinks {
  self: string;
  events: string;
  result: string;
  cancel: string;
}

/** `POST agents/:slug/runs` — 202, answered at once; the run continues in the background. */
export interface AgentRunStart {
  runId: string;
  status: string;
  links: AgentRunLinks;
}

/** `GET agents/:slug/runs/:runId`. */
export interface AgentRunState {
  runId: string;
  agentSlug: string;
  agentVersionId: string;
  versionNumber: number;
  status: string;
  createdAt: string;
  endedAt: string | null;
  durationMs: number | null;
  error: { code: string; message: string } | null;
  links: AgentRunLinks;
}

/** `POST agents/:slug/runs/:runId/cancel` — idempotent. */
export interface AgentRunCancel {
  runId: string;
  status: string;
}

/**
 * TASK-1114 AC-3 (review U-2) — the three fields of a provider connection row (`GET
 * admin/providers/:service`, and the `connections` of `…/platform-defaults`) the Run Inspector
 * needs to NAME the `connectionId` a model call ran on. Read here, not imported from
 * `features/ai-providers`: features never import one another.
 */
export interface RunConnectionRow {
  /** Absent on a `version: 0` placeholder (no row): it names nothing. */
  id?: string;
  provider: string;
  slug?: string;
  name?: string | null;
}
