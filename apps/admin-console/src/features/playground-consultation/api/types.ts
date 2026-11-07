import { normalizeLegacyConsultationStatus } from '@arcaai/types';

/**
 * Playground consultation wire types (frames 50 + 50.1, matrix row 34) —
 * client subsets of the END-USER consultation plane DTOs, verified against
 * `apps/api/src/modules/consultation/*` + `packages/applications`.
 * This plane has TWO job-state spellings: the async POST replies lowercase
 * (`pending|processing|…`, AsyncJobResponse) while the job status route and
 * its SSE stream reply UPPERCASE (`PENDING|RUNNING|…`, JobStatusResponse) —
 * helpers below fold both.
 */

/** ConsultationResponse subset — the demo only reads identity + lifecycle. */
export interface PlaygroundConsultation {
  id: string;
  patientId: string;
  doctorId?: string;
  departmentId?: string | null;
  appointmentDate?: string;
  /** OPEN | RECORDING | PENDING_REVIEW | COMPLETED | CLOSED (gateway enum). */
  status: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpenConsultationRequest {
  patientId: string;
  appointmentDate?: string;
  departmentId?: string;
  metadata?: Record<string, unknown>;
}

/** RecordingStateResponse — `POST :id/recording/{start,stop}`. */
export interface RecordingState {
  consultationId: string;
  status: string;
  recording: boolean;
  sessionId?: string;
  /** Gateway-relative live-summary SSE path (informational; see client.ts builders). */
  sseUrl: string;
  updatedAt: string;
}

export interface GenerateSummaryRequest {
  contextItemIds?: string[];
  /** Deprecated (TASK-1102 AC-9): accepted and ignored. The writing style is chosen by tier. */
  dnaStyleId?: string;
  /** Deprecated (TASK-1102 AC-7): accepted and ignored. Use `documentTemplateSlug`. */
  template?: string;
  /**
   * TASK-1102 — the explicit, sticky document template. A slug sets it; `null` clears an earlier choice
   * ("use the default"); absent leaves it. 403 `TEMPLATE_CHOICE_NOT_ALLOWED` unless the caller is the
   * consultation's doctor; 409 `CONSULTATION_APPROVED` once approved.
   */
  documentTemplateSlug?: string | null;
  includeNER?: boolean;
  options?: Record<string, unknown>;
  idempotencyKey?: string;
}

/** SummaryResponse — `id` IS the summary's contextItemId (approve path param). */
export interface SummaryResult {
  id: string;
  consultationId: string;
  type: string;
  content: string;
  dnaStyleId?: string | null;
  /** Provenance meta (llmProvider/modelName/processingTimeMs) when present. */
  structuredData?: {
    llmProvider?: string;
    modelName?: string;
    processingTimeMs?: number;
    [key: string]: unknown;
  };
  createdAt?: string;
  updatedAt?: string;
  /**
   * OCC row version (`SummaryResponse.version`). The ETag the gateway emits IS
   * `"<version>"` (`ETagInterceptor`), and the DTO documents echoing this field
   * back as `If-Match` — so W1's edit path derives the precondition from here.
   */
  version: number;
}

/** Body of `PATCH :id/summary/:summaryId` (UpdateSummaryRequest). */
export interface UpdateSummaryRequest {
  content?: string;
  changeReason?: string;
  changeSummary?: string;
  changeSource?: 'doctor_edit' | 'ai_regeneration' | 'system';
}

/** AsyncJobResponse — `POST :id/summary/async` (lowercase states). */
export interface AsyncSummaryJob {
  jobId: string;
  status: string;
  consultationId?: string;
  createdAt?: string;
  progress?: number;
  result?: unknown;
  errorMessage?: string;
}

/**
 * JobStatusResponse — `GET consultations/jobs/:jobId` and each default SSE
 * `message` on its stream (UPPERCASE states). Kept as the raw wire shape;
 * use {@link isTerminalConsultationJob} / {@link consultationJobStateLabel}
 * instead of comparing `status` casing by hand.
 */
export interface ConsultationJobStatus {
  jobId: string;
  type?: string;
  status: string;
  progress?: number;
  currentStep?: string;
  consultationId?: string;
  result?: unknown;
  error?: string;
  errorMessage?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Normalise a consultation status from either vocabulary (seven-value lifecycle or a legacy
 * twelve-value row, any casing); null when it is in neither.
 */
export function normalizeScribeStatus(status: string | null | undefined) {
  return status ? normalizeLegacyConsultationStatus(status.toUpperCase()) : null;
}

/** True for COMPLETED/FAILED/CANCELLED in either wire spelling. */
export function isTerminalConsultationJob(status: string | null | undefined): boolean {
  const folded = status?.toUpperCase();
  return folded === 'COMPLETED' || folded === 'FAILED' || folded === 'CANCELLED';
}

/** Display label folding both spellings ('processing' and 'RUNNING' → 'Running'). */
export function consultationJobStateLabel(status: string | null | undefined): string {
  switch (status?.toUpperCase()) {
    case 'PENDING':
      return 'Queued';
    case 'PROCESSING':
    case 'RUNNING':
      return 'Running';
    case 'COMPLETED':
      return 'Completed';
    case 'FAILED':
      return 'Failed';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return 'Unknown';
  }
}

// ─── SSE snapshot shapes (full-state events; clients stay stateless) ───

export interface LiveSummarySection {
  title: string;
  content: string;
}

export interface LiveSummaryEntity {
  text: string;
  type: string;
  confidence?: number;
  /** ICD-10-CM code from the NLP OntologyLinker (curated vocabulary); absent otherwise. */
  icd10?: string;
  /**
   * Character offsets into `runningSummary` — NOT into any one `sections[].content`
   * (`LiveSummaryEntityDto:32-36`). Present on the wire since the DTO was written; the
   * console's mirror omitted them, which is why entities could only ever be chips.
   * Optional: an entity the NLP service could not anchor arrives without them and is
   * simply not marked (see `lib/entity-highlights.ts`).
   */
  start?: number;
  end?: number;
}

/**
 * Per-flush generation stats (`LiveSummaryStatsDto` subset). Real values from
 * the TEXT engine — absent on a legacy idempotency-cache hit; never fabricated.
 */
export interface LiveSummaryStats {
  /** The workflow node's `taskKey` an interpreter-produced summary was stamped with (telemetry — selection is the assigned agent). */
  task_key?: string | null;
  total_ms?: number | null;
  ttft_ms?: number | null;
  tokens_per_second?: number | null;
  prompt_tokens?: number | null;
  predicted_tokens?: number | null;
  provider?: string | null;
  model?: string | null;
}

/** Structured vitals deterministically extracted by the NLP service; fields absent when unmatched. */
export interface LiveSummaryVitals {
  systolic?: number;
  diastolic?: number;
  heartRate?: number;
  spo2?: number;
  temperatureC?: number;
  weightKg?: number;
}

/** LiveSummaryEventDto — scope `consultation_live_summary:<id>`. */
export interface LiveSummarySnapshot {
  consultationId: string;
  runningSummary: string;
  sections: LiveSummarySection[];
  entities: LiveSummaryEntity[];
  /**
   * provenance for an INTERPRETER-produced interim summary. Absent on an ordinary
   * live flush. `source: 'interpreter'` is what distinguishes the two; `ordinal`/`total`
   * position the snapshot within its sequence, and `metadata.stats.task_key` names the
   * resolved task.
 */
  source?: 'interpreter' | string;
  nodeType?: string;
  ordinal?: number;
  total?: number;
  /** Per-flush metadata envelope (`metadata.stats` = generation stats). */
  metadata?: { stats?: LiveSummaryStats | null } | null;
  /** Structured vitals (accumulated across flushes); absent until one is seen. */
  vitals?: LiveSummaryVitals;
  /** True when the most recent TEXT generation call failed; `runningSummary`/`sections` reflect the last successfully generated content (or are empty on a first-flush failure) — never fabricated. */
  textFailed?: boolean;
  updatedAt: string;
  /** Terminal event (recording stopped). */
  closed?: boolean;
}

export type HarnessStageStatus = 'completed' | 'active' | 'pending' | 'failed';

export interface HarnessStage {
  /** extracting_information | assembling_context | drafting_note | running_safety_sensors | finalizing_draft */
  stage: string;
  label: string;
  ordinal: number;
  status: HarnessStageStatus;
  attempt: number;
  at: string;
}

/** HarnessProgressEventDto — scope `consultation_harness_progress:<id>`. */
export interface HarnessProgressSnapshot {
  consultationId?: string;
  total?: number;
  stages: HarnessStage[];
  updatedAt: string;
  closed: boolean;
}

export interface HarnessClaim {
  claimId: string;
  /** groundedness | citation_verify | safety */
  sensor: string;
  verdict: string;
  label?: string;
  ordinal?: number;
  at?: string;
}

/**
 * HarnessAssuranceEventDto — scope `consultation_harness_assurance:<id>`.
 * The terminal NAMED event `assurance_complete` carries the aggregates.
 */
export interface HarnessAssuranceSnapshot {
  consultationId?: string;
  total?: number;
  claims: HarnessClaim[];
  gateDecision?: string;
  safetyFlag?: boolean;
  reducedAssurance?: boolean;
  postSignAlert?: boolean;
  updatedAt: string;
  closed: boolean;
}

/** Two-bucket verdict fold for the review list (PASS chip vs REVIEW chip). */
export function claimVerdictBucket(verdict: string): 'pass' | 'review' {
  switch (verdict.toLowerCase()) {
    case 'pass':
    case 'grounded':
    case 'verified':
    case 'supported':
      return 'pass';
    default:
      return 'review';
  }
}

// ─── Review plane ───

export interface ApproveSummaryRequest {
  overrideSafetyFlag?: boolean;
}

/** SummaryApprovalResponse — `POST :id/summary/:contextItemId/approve`. */
export interface SummaryApproval {
  contextItemId: string;
  approvalStatus: string;
  approvedBy?: string;
  approvedAt?: string;
}

/**
 * ContextItemResponse subset — a persisted TRANSCRIPT context item
 * (`GET :id/context/transcriptions`). `content` is the decrypted transcript
 * text the console slices by `charStart`/`charEnd` to render an evidence
 * snippet and to scroll/highlight the cited span.
 */
export interface TranscriptContextItem {
  id: string;
  type: string;
  content: string;
  metadata?: { subType?: string } | null;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * One transcript segment cited as evidence for a summary
 * `CitedSegmentResponse`). Carries offsets/timing only; the console slices the
 * already-fetched transcript text by `[charStart, charEnd)` for the snippet.
 */
export interface CitedSegment {
  id: string;
  idx: number;
  t0Ms?: number | null;
  t1Ms?: number | null;
  speaker?: string | null;
  charStart?: number | null;
  charEnd?: number | null;
}

/** SummaryProvenanceResponse — `GET :id/summary/:contextItemId/provenance`. */
export interface SummaryProvenance {
  contextItemId: string;
  modelName?: string | null;
  entityFaithfulnessScore?: number | null;
  coverageScore?: number | null;
  ragTriadScore?: number | null;
  sensorScores?: Record<string, unknown> | null;
  citationsMap?: unknown;
  generatedAt?: string | null;
  citedSegments: CitedSegment[];
}

export interface NamedEntityItem {
  id?: string;
  text: string;
  displayText?: string;
  [key: string]: unknown;
}

/** AggregateNerResponse — `GET :id/named-entities?scope=single|chain`. */
export interface NamedEntitiesAggregate {
  consultationId: string;
  scope: string;
  entities: Record<string, NamedEntityItem[]>;
  totalCount: number;
  countByClass: Record<string, number>;
  sources: unknown[];
}
