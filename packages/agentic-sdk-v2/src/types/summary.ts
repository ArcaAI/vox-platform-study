/**
 * @arcaai/vox - Summary Types
 *
 * Types for summary generation and DNA writing style.
 */

import type { GuardrailNotice, KeyFinding } from '@arcaai/types';

// =============================================================================
// Summary Types
// =============================================================================

/**
 * A single named entity extracted via NER.
 */
export interface NEREntity {
  /** The text span of the entity as it appears in the transcript */
  text: string;
  /** Classification label (e.g. MEDICATION, CONDITION, PROCEDURE) */
  label: string;
  /** Confidence score from the NER model, 0-1 */
  confidence?: number;
  /** Character offset start position in the source text */
  startOffset?: number;
  /** Character offset end position in the source text */
  endOffset?: number;
}

/**
 * Summary response from generation
 */
export interface SummaryResponse {
  /** TASK-1050: every warn / unverified guardrail notice the operation raised. Absent on a gateway that predates it. */
  guardrailNotices?: readonly GuardrailNotice[];
  /** TASK-1050: the guardrail evaluation ids of the request (one per request x direction). */
  guardrailEvaluationIds?: readonly string[];
  /** Summary ID */
  id: string;
  /** Associated context item ID */
  contextItemId: string;
  /** Summary content */
  content: string;
  /** Summary type */
  type: 'summary' | 'pre_summary';
  /** LLM provider used */
  llmProvider: string;
  /** Model name used */
  modelName: string;
  /** Processing time in milliseconds */
  processingTimeMs?: number;
  /** DNA style ID if used */
  dnaStyleId?: string;
  /** Named entities extracted when includeNER was true */
  entities?: NEREntity[];
  /**
   * Summary metadata as returned by the backend
   * `SummaryResponse.structuredData`. `cacheHit`/`qualityScore` are surfaced
   * here so the version browser / list can badge cache and quality.
   */
  structuredData?: {
    llmProvider?: string;
    modelName?: string;
    processingTimeMs?: number;
    dnaStyleId?: string;
    inputTokens?: number;
    outputTokens?: number;
    cacheHit?: boolean;
    qualityScore?: number;
    /**
     * Which tier of the 3-tier prompt fallback produced
     * this summary (server `PromptResolutionTier`). Surfaced so the UI can badge
     * "Preferred prompt" / "Dept prompt" / "Default". The value already flows
     * server→TEXT; this just types it on the SDK boundary (no runtime change).
     */
    promptResolvedFrom?: 'preferred' | 'department' | 'default';
    /** Id of the resolved department/preferred prompt template. */
    resolvedPromptId?: string;
    [key: string]: unknown;
  };
  /** Current version number for the version browser. */
  versionNumber?: number;
  /** Lifecycle status (DRAFT/APPROVED/LOCKED). */
  status?: string;
  /** Last-updated timestamp. */
  updatedAt?: string;
  /** Creation timestamp */
  createdAt: string;
  /**
   * Row version for optimistic concurrency control — DISTINCT from
   * `versionNumber` (the version-browser snapshot counter). Echoed back as
   * `If-Match: "<version>"` (plus the body-field `expectedVersion`) by
   * `updateSummary` / `approveSummary`.
   */
  version?: number;
  /** `…/summary/latest` only (TASK-1068) — the NOTE context item id. Absent on an older gateway. */
  noteId?: string;
  /** `…/summary/latest` only (TASK-1068) — the note's CONTENT version (not the OCC `version`). */
  noteVersion?: number;
  /** `…/summary/latest` only (TASK-1068) — the encounter the note belongs to. */
  encounterSeq?: number;
  /** `…/summary/latest` only (TASK-1068) — why this note version exists. */
  reason?: NoteVersionReason;
  /** `…/summary/latest` only (TASK-1074) — the note's encounter's Key Findings, offsets into `content`. Absent on an older gateway. */
  keyFindings?: KeyFinding[];
  /** `…/summary/latest` only (TASK-1074) — the encounter `keyFindings` belong to. */
  keyFindingsEncounterSeq?: number;
}

/**
 * Why a stored note version exists (TASK-1068): `initial`, `retry` (after a failed governing run),
 * `resumed` (after a resumed recording), `regenerated` (an explicit regenerate, or a clinician/section
 * edit), `review_resolved` (the version written under a review, once the review is over).
 */
export type NoteVersionReason = 'initial' | 'retry' | 'resumed' | 'regenerated' | 'review_resolved';

// =============================================================================
// DNA Writing Style
// =============================================================================

/**
 * DNA Writing Style
 * Represents a doctor's personalized writing style
 */
export interface DNAStyle {
  /** Style ID */
  id: string;
  /** Style name */
  name: string;
  /** Style description */
  description?: string;
  /** Style data (analysis results) */
  styleData: DNAStyleData;
  /** User ID this style belongs to */
  userId?: string;
  /** Creation timestamp */
  createdAt?: string;
}

/**
 * DNA style analysis data
 */
export interface DNAStyleData {
  /** Average sentence length */
  avgSentenceLength?: number;
  /** Vocabulary complexity score */
  vocabularyComplexity?: number;
  /** Formality level (0-1) */
  formalityLevel?: number;
  /** Common phrases */
  commonPhrases?: string[];
  /** Preferred abbreviations */
  abbreviations?: string[];
  /** Section ordering preferences */
  sectionOrder?: string[];
  /** Raw analysis data */
  raw?: Record<string, unknown>;
}

// =============================================================================
// Summary Generation Options
// =============================================================================

/**
 * Pre-summary generation options
 */
export interface PreSummaryOptions {
  /** DNA style ID to use */
  dnaStyleId?: string;
  /**
   * Previous consultations (same patient, at most 5) whose notes feed THIS pre-summary. Omit to use
   * the visits named at open; `[]` uses no previous visit.
   */
  previousConsultationIds?: string[];
  /** Additional options */
  options?: Record<string, unknown>;
}

/**
 * Summary generation options
 */
export interface SummaryOptions {
  /** Custom transcription to use (overrides auto-collected) */
  transcription?: string;
  /** DNA style ID to use */
  dnaStyleId?: string;
  /** Template name/ID to use */
  template?: string;
  /** Include NER entities in summary */
  includeNER?: boolean;
  /** Include shared context from chain */
  includeSharedContext?: boolean;
  /** Additional options */
  options?: Record<string, unknown>;
}

// =============================================================================
// Async Summary Job Types (SUM-01)
// =============================================================================

/**
 * Status of an async summary job.
 */
export type SummaryJobStatus = 'pending' | 'processing' | 'completed' | 'failed';

/**
 * Response from async summary generation endpoints (HTTP 202).
 *
 * Backend returns a job ID that can be polled for status/result.
 */
export interface AsyncJobResponse {
  /** TASK-1050: every warn / unverified guardrail notice the operation raised. Absent on a gateway that predates it. */
  guardrailNotices?: readonly GuardrailNotice[];
  /** TASK-1050: the guardrail evaluation ids of the request (one per request x direction). */
  guardrailEvaluationIds?: readonly string[];
  /** Unique job ID */
  jobId: string;
  /** Current job status */
  status: SummaryJobStatus;
  /** Consultation this job is for */
  consultationId: string;
  /** Creation timestamp */
  createdAt: string;
  /** Progress percentage (0-100), available while processing */
  progress?: number;
  /** Summary result, available when status is 'completed' */
  result?: Partial<SummaryResponse>;
  /** Error message, available when status is 'failed' */
  errorMessage?: string;
}

// =============================================================================
// Comprehensive Summary Types (SUM-02)
// =============================================================================

/**
 * Response from comprehensive (cross-chain) summary generation.
 *
 * Aggregates content across linked consultations in a chain.
 */
export interface ComprehensiveSummaryResponse {
  /** Summary ID */
  id: string;
  /** Summary content */
  content: string;
  /** IDs of consultations included in the comprehensive summary */
  consultationIds: string[];
  /** Creation timestamp */
  createdAt: string;
  /** LLM model used */
  modelName?: string;
  /** Processing time in milliseconds */
  processingTimeMs?: number;
  /** DNA style ID if used */
  dnaStyleId?: string;
}

/**
 * Options for comprehensive summary generation.
 */
export interface ComprehensiveSummaryOptions {
  /** DNA style ID to use */
  dnaStyleId?: string;
  /** Include NER entities in summary */
  includeNER?: boolean;
  /** Additional options */
  options?: Record<string, unknown>;
}

// =============================================================================
// Summary State & Actions
// =============================================================================

/**
 * Summary state exposed by useArca hook
 */
export interface SummaryState {
  /** Latest pre-summary */
  preSummary: SummaryResponse | null;
  /** Latest final summary */
  summary: SummaryResponse | null;
  /** All summaries for current consultation */
  all: SummaryResponse[];
  /** Current DNA writing style */
  dnaStyle: DNAStyle | null;
  /** Whether summary is being generated */
  isGenerating: boolean;
  /** Whether DNA is being analyzed */
  isAnalyzingDNA: boolean;
  /** Error if any */
  error: Error | null;
}

/**
 * Summary actions interface
 */
export interface SummaryActions {
  /** Generate a pre-summary from case notes */
  generatePreSummary: (options?: PreSummaryOptions) => Promise<SummaryResponse>;
  /** Generate a final summary */
  generateSummary: (options?: SummaryOptions) => Promise<SummaryResponse>;
  /** Update an existing summary */
  updateSummary: (id: string, content: string, options?: UpdateSummaryOptions) => Promise<void>;
  /**
   * Analyze texts to create/update DNA style.
   * @deprecated No backend endpoint exists for DNA analysis (SUM-06).
   * This method will throw at runtime. Planned for a future release.
   */
  analyzeDNA: (texts: string[]) => Promise<DNAStyle>;
  /**
   * Load user's DNA style.
   * @deprecated No backend endpoint exists for DNA style loading (HOOK-03).
   * This method will throw at runtime. Planned for a future release.
   */
  loadDNAStyle: (userId?: string) => Promise<DNAStyle | null>;
}

// =============================================================================
// Summary Versioning Types (WS-3)
// =============================================================================

/**
 * Options for updating a summary with change tracking metadata.
 * Passed to SummaryService.updateSummary() to create a version snapshot.
 */
export interface UpdateSummaryOptions {
  /**
   * Row version to compare-and-set against. Sent both as
   * `If-Match: "<version>"` and as the body-field `expectedVersion`.
   * Defaults to the version the SDK holds for the summary in its store.
   */
  expectedVersion?: number;
  changeReason?: string;
  changeSummary?: string;
  changeSource?: 'doctor_edit' | 'ai_regeneration' | 'system';
}

/**
 * A version snapshot of a summary (ContextItemVersion).
 * Created automatically when a summary is updated.
 */
/** TASK-1103: one target system's EMR-sync status of a note version. */
export type ExternalSyncStatus = 'COMMITTED' | 'FAILED' | 'ISOLATED';

export interface ExternalSyncEntry {
  target: string;
  status: ExternalSyncStatus;
  /** ISO 8601. */
  syncedAt: string;
  externalRef: string | null;
}

/** Body of `PUT …/summary/:contextItemId/versions/:versionNumber/external-sync`. */
export interface SetExternalSyncInput {
  /** Target system slug, `^[a-z][a-z0-9-]{1,31}$`. */
  target: string;
  status: ExternalSyncStatus;
  /** ISO 8601. */
  syncedAt: string;
  /** The target's own id for the note, at most 128 chars. Never patient data. */
  externalRef?: string;
}

export interface ExternalSyncResponse extends ExternalSyncEntry {
  versionNumber: number;
}

export interface SummaryVersionEntry {
  id: string;
  contextItemId: string;
  versionNumber: number;
  content: string;
  changeReason?: string;
  changeSource?: string;
  changedBy?: string;
  createdAt: string;
  /** EMR-sync status of THIS version per target (TASK-1103); empty when never synced. */
  externalSync?: ExternalSyncEntry[];
}

/**
 * Lightweight summary metadata for listing/display.
 */
export interface SummaryMeta {
  id: string;
  type: string;
  versionNumber: number;
  status: string;
  createdAt: string;
  updatedAt: string;
}

// =============================================================================
// Summary Tagging Types
// =============================================================================

/**
 * A tag attached to a summary (polymorphic `Tag` row, resourceTypeName =
 * `ContextItem`, resourceId = the summary's context-item id).
 */
export interface SummaryTag {
  id: string;
  resourceTypeName?: string;
  resourceId?: string;
  tagKey?: string;
  tagValue: string;
  description?: string;
  color?: string;
  icon?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Input for tagging a summary. The server fixes `resourceTypeName`/`resourceId`
 * and tenant; only the tag payload is accepted from the client.
 */
export interface CreateSummaryTagInput {
  tagValue: string;
  tagKey?: string;
  description?: string;
  color?: string;
  icon?: string;
}

/**
 * Result of diffing two summary versions via the backend `/diff` endpoint.
 * `from` is the earlier version, `to` the later one — feed both into the
 * shared `VersionDiffPanel`.
 */
export interface VersionDiff {
  contextItemId: string;
  from: SummaryVersionEntry;
  to: SummaryVersionEntry;
}

// =============================================================================
// Extended Summary Generation Options (WS-B)
// =============================================================================

/**
 * Extended options for summary generation via useArca hook.
 *
 * Field reconciliation between SDK and backend
 * (`GenerateSummaryRequest`):
 *
 *   - `transcript` → backend `transcription` (DEPRECATED legacy name).
 *   - `promptTemplateId` → backend `template` (DEPRECATED legacy name).
 *   - `departmentId` → mapped into `options.departmentId` (no first-class
 *                          backend field; bag transport for analytics).
 *
 * `useArcaSummary` normalises the legacy fields to the canonical names at
 * the network boundary. Prefer the canonical fields in new code.
 */
export interface SummaryGenerationOptions {
  /**
   * @deprecated TASK-1102: accepted by the gateway and ignored. The writing style is chosen by tier
   * (doctor, then department house style, then hospital style); read the outcome with
   * `useWritingStyleProvenance()`.
   */
  dnaStyleId?: string;
  /**
   * Explicit document template for this consultation, kept for every later write (sticky) — TASK-1102.
   * A string sets it, `null` clears an earlier choice, omit to leave it. Must be one of
   * `useDocumentTemplateResolution().selectable` (400 `TEMPLATE_NOT_SELECTABLE`); only the
   * consultation's doctor may choose (403 `TEMPLATE_CHOICE_NOT_ALLOWED`); 409 `CONSULTATION_APPROVED`
   * once approved; 409 `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE` with a section subset.
   * Honoured by `generateSummaryAsync` only (the pre-summary route has no template).
   */
  documentTemplateSlug?: string | null;
  includeNER?: boolean;
  /**
   * Pre-summary only (`pre-summary/async`): the previous consultations (same patient, at most 5)
   * whose notes feed THIS call. Omit to use the visits named at open; `[]` uses no previous visit.
   * Dropped (with a one-time warning) on the final-note route, which has no such field.
   */
  previousConsultationIds?: string[];
  /**
   * @deprecated Never sent. The gateway refuses transcript text on `summary/async` (400
   * `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`); add the encounter text as a TRANSCRIPT context item
   * (`kindKey: 'transcript'`, `content`) before requesting the note.
   */
  transcript?: string;
  /** @deprecated Use `documentTemplateSlug`. */
  promptTemplateId?: string;
  /** @deprecated Forwarded inside `options.departmentId`. */
  departmentId?: string;
  /** @deprecated Never sent — see {@link SummaryGenerationOptions.transcript}. */
  transcription?: string;
  /**
   * Canonical prompt-template id/name.
   *
   * @deprecated TASK-1102 AC-7: accepted by the gateway and ignored. Use `documentTemplateSlug`.
   */
  template?: string;
  /** Subset of context items to anchor the summary against. */
  contextItemIds?: string[];
  /** Free-form options bag forwarded verbatim to the backend. */
  options?: Record<string, unknown>;
  /**
   * Explicit idempotency key. If omitted the hook mints a
   * UUID per user-action so duplicate POSTs (double-clicks, retries, hot
   * reloads) dedupe to the same job server-side.
   */
  idempotencyKey?: string;
}

/**
 * Comprehensive (cross-chain) summary options.
 *
 * Widened from `{ dnaStyleId; includeNER }` to mirror
 * `ComprehensiveSummaryRequest` on the backend, which also accepts
 * `template`, `includeLabResults`, and a free-form `options` bag.
 */
export interface ComprehensiveSummaryGenerationOptions {
  dnaStyleId?: string;
  includeNER?: boolean;
  includeLabResults?: boolean;
  template?: string;
  options?: Record<string, unknown>;
  /** See {@link SummaryGenerationOptions.idempotencyKey}. */
  idempotencyKey?: string;
}

// =============================================================================
// Summary Approval Types (Story 148)
// =============================================================================

/**
 * Approval status for a finalized summary.
 * Approved summaries are locked and cannot be further edited without reopening.
 */
export type SummaryApprovalStatus = 'DRAFT' | 'APPROVED' | 'LOCKED';

/**
 * Response from approving a summary.
 */
export interface SummaryApprovalResponse {
  contextItemId: string;
  approvalStatus: SummaryApprovalStatus;
  approvedBy: string;
  approvedAt: string;
}

// =============================================================================
// Default Values
// =============================================================================

/**
 * Default summary state
 */
export const DEFAULT_SUMMARY_STATE: SummaryState = {
  preSummary: null,
  summary: null,
  all: [],
  dnaStyle: null,
  isGenerating: false,
  isAnalyzingDNA: false,
  error: null,
};
