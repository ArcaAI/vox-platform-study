/**
 * Wire types mirroring the prompt-management DTOs in @arcaai/applications
 * (PromptTemplateResponse and friends — the console cannot import that server
 * package, so the shapes are declared here once, matching the gateway).
 */

import type { ResourceStatus } from '@/shared/api';
import type { RunMetrics } from '@/shared/run-metrics';
import type { UsageAgentRef, UsageDepartmentRef, UsageWorkflowRef } from '@/shared/where-used';

export type PromptTemplateCategory = 'SYSTEM' | 'SUMMARY' | 'DNA_ANALYSIS' | 'CUSTOM';
/**
 * Mirrors the `PromptTemplateStatus` Prisma enum
 * (`packages/database/src/prisma/db_main/prompt-template.prisma`).
 *
 * `APPROVED` was MISSING here — the retired `/prompt-studio` feature
 * declared all three while this copy stopped at PUBLISHED, so an approved row
 * coming back from the list endpoint was already outside the declared type. The
 * governance fold made it load-bearing (the approve write returns APPROVED), so
 * the type is corrected rather than worked around.
 */
export type PromptTemplateStatus = 'DRAFT' | 'PUBLISHED' | 'APPROVED';
export type PromptTemplateScope = 'TENANT_DEFAULT' | 'DEPARTMENT_DEFAULT' | 'USER_PERSONAL';

/** The five typed shapes a declared prompt variable may take (TASK-890 §3.6). */
export type PromptVariableType = 'string' | 'number' | 'boolean' | 'date' | 'json';

/**
 * A typed prompt-variable declaration (TASK-890 §3.6, OD-K) — what
 * `PromptTemplate.variables` / `PromptVersion.variables` store as an ARRAY.
 * Replaces the pre-TASK-890 `{ [name]: { type, required } }` map: there is no
 * read-side normaliser for that shape any more.
 */
export interface PromptVariableDeclaration {
  name: string;
  type: PromptVariableType;
  required: boolean;
  /** Default value (as a string; coerced to `type` at render time). */
  default?: string;
  description?: string;
  source?: { kind: 'context' | 'static'; path?: string };
}

/** TASK-1131 AC-12 — the audited override behind the served version (PromptScreeningOverrideResponse). */
export interface PromptScreeningOverride {
  overriddenBy: string;
  overriddenAt: string;
  reason: string;
  versionNumber: number;
  bodyDigests: string[];
  findings: Array<{ code: string; check?: string; digest: string; regions?: string[] }>;
  windows?: number;
  offScopeWindows?: number;
}

/** TASK-1131 AC-11 — the `override` body of an approve: a reason, and the step-up password. */
export interface ScreeningOverrideInput {
  reason: string;
  password: string;
}

/**
 * GET /admin/prompt-templates rows (PromptTemplateResponse). `version` is the
 * OCC row token (echo as If-Match), DISTINCT from `currentVersionNumber` —
 * the human-meaningful PromptVersion history counter shown as "vN".
 */
export interface PromptTemplate {
  /** TASK-1131 AC-B1 — only on the approve response that raised them, one per code. */
  screeningAdvisories?: Array<{ code: string; reason: string }>;
  id: string;
  /**
   * Owning tenant. `SYSTEM_TENANT_ID` marks a platform/library row, which only
   * a super admin may approve (the server's OD-3 split gate); every other row
   * is the tenant's own and needs `manage:PromptTemplate`.
   */
  tenantId?: string;
  name: string;
  description?: string;
  content: string;
  category: PromptTemplateCategory;
  scope?: PromptTemplateScope;
  status: PromptTemplateStatus;
  variables?: Record<string, unknown>;
  /** Server-truncated (400 chars) preview of `content` — the list/picker projection (TASK-890 §3.6). */
  contentPreview?: string;
  /** Typed variable declarations, parsed from `variables`. Always an array (empty when none declared). */
  declaredVariables?: PromptVariableDeclaration[];
  currentVersionNumber: number;
  /**
   * The `PromptVersion` snapshot pinned at the last approval; `null`/absent =
   * never approved. `PromptResolutionService` serves THIS snapshot to clinical
   * flows, never the mutable `content` row — so `approvedVersionNumber <
   * currentVersionNumber` means the template has been edited ahead of what is
   * actually running. Optional here because older gateways omit the field.
   */
  approvedVersionNumber?: number | null;
  /** TASK-1131 AC-12 — present only while the served version was approved over a medical-scope refusal. */
  screeningOverride?: PromptScreeningOverride;
  /**
   * TASK-890 §3.4 — reference-set provenance, the prompt counterpart of
   * `Agent.sourceAgentId`. Set = this row was CLONED from the SYSTEM reference
   * set when the tenant was provisioned; `templateLocked` = the platform owns
   * it and the tenant may not edit it. Optional: older gateways omit both.
   */
  sourceTemplateId?: string | null;
  templateLocked?: boolean;
  departmentId?: string;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
  resourceStatus?: ResourceStatus;
  /** Score (0-100 per DTO example; service emits [0,1]) of the last test run. */
  lastTestScore?: number;
  lastTestAt?: string;
  version: number;
}

/**
 * List query for GET /admin/prompt-templates. NOTE: unlike the platform's
 * zero-based PaginatedQuery, this controller is ONE-based (`page || 1`);
 * page=0 silently becomes page 1.
 */
export interface ListTemplatesParams {
  category?: PromptTemplateCategory;
  status?: PromptTemplateStatus;
  departmentId?: string;
  search?: string;
  includeDisabled?: boolean;
  scope?: PromptTemplateScope;
  ownerUserId?: string;
  /** One-based page number (this endpoint deviates from the 0-based convention). */
  page?: number;
  limit?: number;
  [key: string]: string | number | boolean | undefined | null;
}

export interface CreateTemplateRequest {
  name: string;
  description?: string;
  content: string;
  category: PromptTemplateCategory;
  status?: PromptTemplateStatus;
  /** TASK-890 §3.6 — an ARRAY of typed declarations; the retired map shape 400s. */
  variables?: PromptVariableDeclaration[];
  departmentId?: string;
  tags?: string[];
  scope?: PromptTemplateScope;
  ownerUserId?: string;
  /** TASK-1057 — audit note on create; demanded when the `promptTemplate.create` policy is required. */
  changeReason?: string;
}

/** PATCH :id body — If-Match route; expectedVersion is added by the client. */
export interface UpdateTemplateRequest {
  name?: string;
  description?: string;
  content?: string;
  status?: PromptTemplateStatus;
  /** TASK-890 §3.6 — an ARRAY of typed declarations; the retired map shape 400s. */
  variables?: PromptVariableDeclaration[];
  tags?: string[];
  /** Stored in the PromptVersion history row. */
  changeReason?: string;
  resourceStatus?: 'ENABLED' | 'DISABLED';
}

/** GET :id/versions rows (PromptVersionResponse). */
export interface PromptVersion {
  id: string;
  promptTemplateId: string;
  versionNumber: number;
  content: string;
  variables?: Record<string, unknown>;
  changeReason?: string;
  changedBy?: string;
  createdAt: string;
}

/** One line-diff segment (shape-compatible with the `diff` npm package). */
export interface PromptDiffChange {
  value: string;
  added?: boolean;
  removed?: boolean;
  count?: number;
}

export interface PromptDiffStats {
  additions: number;
  deletions: number;
  unchanged: number;
}

export interface PromptFieldDiff {
  field: string;
  changed: boolean;
  before?: string;
  after?: string;
  changes: PromptDiffChange[];
  stats: PromptDiffStats;
}

/**
 * GET :id/versions/:from/diff/:to (PromptVersionDiffResponse). Top-level
 * changes/patch/stats are the COMBINED content+variables line diff;
 * `fields[]` is the per-field breakdown.
 */
export interface PromptVersionDiff {
  promptTemplateId: string;
  fromVersion: number;
  toVersion: number;
  fields: PromptFieldDiff[];
  changes: PromptDiffChange[];
  patch: string;
  stats: PromptDiffStats;
}

/**
 * POST :id/test body — If-Match route; expectedVersion is added by the
 * client. `sampleInput` and `goldenCaseId` are mutually exclusive (the panel
 * enforces the XOR client-side); omitting `provider`/`model`/`versionNumber`
 * falls back to the tenant default / current draft content respectively.
 */
export interface TestTemplateRequest {
  /** Sample values interpolated into the template `{{variables}}`. */
  variables?: Record<string, unknown>;
  /** Extra sample input (e.g. transcript excerpt) appended to the prompt. Mutually exclusive with `goldenCaseId`. */
  sampleInput?: string;
  /** Golden-case example data (PHI-safe reference decrypted server-side). Mutually exclusive with `sampleInput`. */
  goldenCaseId?: string;
  /** Explicit provider override; omitted = tenant default via the HarnessPolicy cascade. */
  provider?: string;
  /** Explicit model override; only meaningful alongside `provider`. */
  model?: string;
  /**
   * Assemble the prompt ONLY — no generation, no task, instant response
   * (BUG-018). The ack comes back as `mode: 'dry-run'` carrying
   * `assembledPrompt`.
   */
  dryRun?: boolean;
  /** Test a specific pinned PromptVersion instead of the current draft content. */
  versionNumber?: number;
  /**
   * TASK-1085 — test the UNSAVED edit instead of the saved draft. Screened by guardrail before
   * anything runs (409 `PROMPT_SCREENING_REFUSED` / 503 `PROMPT_SCREENING_UNAVAILABLE`), never
   * saved. Mutually exclusive with `versionNumber`.
   */
  inline?: InlinePromptEdit;
}

/** TASK-1085 — the content + declarations of an unsaved Overview edit, as the test route takes them. */
export interface InlinePromptEdit {
  content: string;
  variables: PromptVariableDeclaration[];
}

/** Per-dimension breakdown behind the composite test score. */
export interface PromptTestMetrics {
  wordCount: number;
  nonEmpty: boolean;
  lengthScore: number;
  jsonExpected: boolean;
  jsonValid: boolean | null;
  variablesDeclared: number;
  variableCoverage: number | null;
}

/**
 * POST :id/test ack (BUG-018). The endpoint returns IMMEDIATELY — a blocking
 * 2–3½ minute generation always 524'd at the CDN. `mode: 'stream'` carries the
 * TEXT task to stream; `mode: 'dry-run'` carries the assembled prompt only and
 * opens no stream. `provider`/`model` are the EFFECTIVE resolved selection, so
 * the panel can show which model actually ran.
 */
export interface PromptTestAck {
  mode: 'stream' | 'dry-run';
  provider: string;
  model: string;
  assembledPrompt: string;
  /** Present on `mode: 'stream'` only. */
  taskId?: string;
  /** Gateway SSE path (`text-generations/tasks/<taskId>/stream`); `mode: 'stream'` only. */
  streamUrl?: string;
  /** TASK-1085 — `true` when the run tested an unsaved edit. */
  inline?: boolean;
}

/** POST :id/test/finalize body — persists the score once the stream is done. */
export interface FinalizeTestRequest {
  taskId: string;
  expectedVersion: number;
  /** TASK-1085 — the unsaved edit the run was started with; finalize then records the run without writing the row. */
  inline?: InlinePromptEdit;
}

/**
 * POST :id/test result (PromptTestResultResponse). `version` is the row's NEW
 * OCC token after the score/output were persisted, so the caller can keep
 * editing without a re-fetch.
 */
export interface PromptTestResult {
  id: string;
  /** Composite deterministic output-quality proxy in [0, 1]. */
  score: number;
  output: string;
  testedAt: string;
  version: number;
  metrics?: PromptTestMetrics;
  /**
   * TASK-1083 — what the run itself cost, as the SERVER measured it (latency and first token from
   * the TEXT service, billed tokens, a price-book cost estimate). Absent from an older gateway;
   * individual values are null when unmeasured.
   */
  runMetrics?: RunMetrics | null;
  /** TASK-1085 — `true` for a run of an unsaved edit: nothing was written, `version` is unchanged. */
  inline?: boolean;
}

/** GET :id/usage (PromptUsageStatsResponse — all-time, not windowed). */
export interface PromptUsageStats {
  totalUsages: number;
  lastUsedAt: string | null;
}

/**
 * GET :id/where-used (TASK-1081) — what still depends on the template. `count` counts agent and
 * workflow LINEAGES plus departments (four versions of one agent are one referrer); the arrays are
 * version rows.
 */
export interface PromptTemplateWhereUsed {
  count: number;
  agents: UsageAgentRef[];
  workflows: UsageWorkflowRef[];
  departments: UsageDepartmentRef[];
}

export interface PromptUsageByDepartment {
  departmentId: string | null;
  count: number;
}

export interface PromptUsageByDoctor {
  doctorId: string | null;
  count: number;
}

export interface PromptUsageByDay {
  /** UTC day bucket (YYYY-MM-DD). */
  day: string;
  count: number;
}

/** GET analytics/usage (PromptUsageAnalyticsResponse). */
export interface PromptUsageAnalytics {
  totalUsages: number;
  byDepartment: PromptUsageByDepartment[];
  byDoctor: PromptUsageByDoctor[];
  byDay: PromptUsageByDay[];
}

/** GET usage-records rows (PromptUsageRecordResponse — one agent run each). */
export interface PromptUsageRecord {
  id: string;
  promptTemplateId?: string | null;
  promptVersionNumber?: number | null;
  consultationId?: string | null;
  doctorId?: string | null;
  departmentId?: string | null;
  createdAt: string;
  /** TASK-1083 — `'PROMPT_TEST'` for a template test run, null for a consultation resolution. */
  source?: string | null;
  /** TASK-1083 — the test run's server-measured metrics; null/absent for a row that has none. */
  runMetrics?: RunMetrics | null;
  /** TASK-1085 — `true` for a test run of an unsaved edit. */
  inline?: boolean;
}

/** GET usage-records query — ZERO-based page (default 0), unlike the list. */
export interface ListUsageRecordsParams {
  page?: number;
  limit?: number;
  promptTemplateId?: string;
  [key: string]: string | number | boolean | undefined | null;
}

/**
 * POST assign-department body (AssignDepartmentPromptRequest). The REQUIRED
 * expectedVersion is the DEPARTMENT row's OCC version (from a prior
 * departments read) — not the template's.
 */
export interface AssignDepartmentRequest {
  departmentId: string;
  preSummaryPromptId?: string | null;
  newPatientPromptId?: string | null;
  revisitPromptId?: string | null;
  expectedVersion: number;
}

/**
 * GET /admin/departments rows (DepartmentResponse projection): the assign
 * dialog needs the id/code/name for the select, the current slot assignments,
 * and `version` as the assign-department expectedVersion source.
 */
export interface Department {
  id: string;
  code?: string;
  name?: string;
  isRootDepartment: boolean;
  preSummaryPromptId?: string;
  newPatientPromptId?: string;
  revisitPromptId?: string;
  resourceStatus?: ResourceStatus;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** GET admin/harness/golden-sets row — a slim GoldenSetResponse projection. */
export interface EvalGoldenSet {
  id: string;
  name: string;
  description?: string | null;
  pinnedVersion?: string | null;
}

export interface EvalGoldenSetList {
  items: EvalGoldenSet[];
  total: number;
}

/** NOTE: `page` is ONE-based on this endpoint (matches the harness-ops copy). */
export interface ListEvalGoldenSetsParams {
  page?: number;
  limit?: number;
  [key: string]: string | number | boolean | undefined | null;
}

/**
 * GET admin/harness/golden-sets/:id/cases row — a slim GoldenCaseMetaResponse
 * projection (PHI-SAFE metadata only; the encrypted transcript/reference note
 * are never surfaced through this plane). Feeds the Test Bench's "Golden
 * case" example-data picker.
 */
export interface EvalGoldenCase {
  id: string;
  goldenSetId: string;
  label?: string | null;
}

export interface EvalGoldenCaseList {
  items: EvalGoldenCase[];
  total: number;
}

export interface ListEvalGoldenCasesParams {
  page?: number;
  limit?: number;
  [key: string]: string | number | boolean | undefined | null;
}

/** GET admin/harness/eval-runs row — a slim EvalRunResponse projection. */
export interface AgentEvalRun {
  id: string;
  goldenSetId: string;
  status: string | null;
  /** How the run was triggered: MANUAL (run-now) | PROMOTION (approve/pin gate) | CI. Null on legacy rows. */
  triggerType: string | null;
  startedAt: string | null;
  completedAt: string | null;
  aggregateScores: unknown;
  createdAt: string;
}

export interface AgentEvalRunList {
  items: AgentEvalRun[];
  total: number;
}

/** NOTE: `page` is ONE-based on this endpoint (matches the harness-ops copy). */
export interface ListAgentEvalRunsParams {
  goldenSetId?: string;
  page?: number;
  limit?: number;
  [key: string]: string | number | boolean | undefined | null;
}

/** POST golden-sets/:id/run result (EvalRunTriggerResponse) — synchronous run-now verdict. */
export interface EvalRunTrigger {
  runId: string;
  passed: boolean;
  failures: string[];
  aggregates: Record<string, number>;
}

// ---------------------------------------------------------------------------
// `DepartmentAgentVersion` history (`GET :id/versions`) and
// `AgentPromotion` lineage (`GET admin/agent-promotions?targetAgentId=`).
// Both READ-only: the immutable audit trail already write, with
// no console surface until now. Mirrors
// `DepartmentAgentVersionResponse`/`AgentPromotionResponse` in
// `packages/applications/src/services/{departmentAgent,agentPromotion}/dto/`.
// ---------------------------------------------------------------------------
