/**
 * Request/response types for the v2 native, consultation-bound summarization
 * surface. Wire shapes are camelCase and served by
 * `apps/api/src/modules/consultation/consultation.controller.ts` (summary
 * routes) and `consultation-job.controller.ts` (async job routes) under
 * `POST/GET/PATCH /api/v1/consultations/:id/summary*` and
 * `/api/v1/consultations/jobs/:jobId*`.
 */

import type { ConsultationProcessing, GoverningRunSummary, KeyFinding } from '@arcaai/types';
import type { ConsultationStatus as ConsultationLifecycleStatus } from '@arcaai/types';
import type { GuardrailResultFields } from './guardrail';

// -----------------------------------------------------------------------------
// Requests
// -----------------------------------------------------------------------------

/**
 * Body of `POST /api/v1/consultations/:id/summary` and
 * `POST /api/v1/consultations/:id/summary/async`.
 * Mirrors `GenerateSummaryRequest` (`packages/applications/.../generate-summary.request.ts`).
 *
 * There is no transcript field. The note is built from what the consultation already holds, and the
 * gateway answers a body carrying `transcription` with a 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`
 * (removed from this type in TASK-1127; it was accepted and never read). Add the encounter text
 * first with `hope.consultations.addContext(id, { type: 'TRANSCRIPT', kindKey: 'transcript', content })`
 * (`POST consultations/:id/context`), then request the note. A text-only consultation runs
 * `open` -> `start` (no session) -> that context call -> `stop` -> `generateSummary`.
 */
export interface GenerateSummaryRequest {
  /**
   * DNA Style ID for summarization.
   *
   * @deprecated TASK-1102: accepted and ignored. The writing style is chosen by tier (doctor ->
   * department house style -> hospital style); read the outcome with
   * `ConsultationHandle.writingStyle()`.
   */
  dnaStyleId?: string;
  /**
   * Template to use for summarization.
   *
   * @deprecated TASK-1102 AC-7: accepted and ignored. Use {@link documentTemplateSlug}.
   */
  template?: string;
  /**
   * Explicit document template for this consultation, kept for every later write (sticky). A string
   * sets it, `null` clears an earlier choice, omit to leave it. Must be one of
   * `ConsultationHandle.selectableDocumentTemplates()`: 400 `TEMPLATE_NOT_SELECTABLE` otherwise;
   * 403 `TEMPLATE_CHOICE_NOT_ALLOWED` unless the caller is the consultation's doctor (or a service
   * account acting as that doctor); 409 `CONSULTATION_APPROVED` once approved; 409
   * `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE` with `sectionKeys` and a different template.
   */
  documentTemplateSlug?: string | null;
  /** Include Named Entity Recognition. */
  includeNER?: boolean;
  /** Specific context item IDs to use for summarization. */
  contextItemIds?: string[];
  /** Additional options for summarization. */
  options?: Record<string, unknown>;
  /**
   * @deprecated Ignored and stripped before sending. The note is written in the tenant's configured
   * output language (HOPE TASK-1001); the gateway answers 400 for this field.
   */
  outputLanguage?: string;
  /**
   * Regenerate only these sections. The other sections are carried over from the latest note
   * version into a new one. A 409 once the consultation is approved.
   */
  sectionKeys?: string[];
  /**
   * Idempotency key (UUID) for safe POST retries / double-clicks.
   *
   * This is a BODY field on this endpoint, not an `Idempotency-Key` HTTP
   * header — the gateway Redis-dedupes by `(tenantId, userId, key)` and
   * returns the prior `jobId` on collision (HTTP 200).
   */
  idempotencyKey?: string;
}

/**
 * Body of `POST /api/v1/consultations/:id/summary/pre-summary` and
 * `POST /api/v1/consultations/:id/summary/pre-summary/async`.
 * Mirrors `GeneratePreSummaryRequest` (`packages/applications/.../generate-presummary.request.ts`).
 */
export interface GeneratePreSummaryRequest {
  /** DNA Style ID for pre-summarization. */
  dnaStyleId?: string;
  /** Specific case note IDs to use; if omitted, uses all case notes. */
  caseNoteIds?: string[];
  /** Previous consultations (same patient, at most 5) feeding this pre-summary; omit for the visits named at open, `[]` for none. */
  previousConsultationIds?: string[];
  /** Additional options for pre-summarization. */
  options?: Record<string, unknown>;
  /**
   * Idempotency key (UUID) for safe POST retries / double-clicks.
   *
   * This is a BODY field on this endpoint, not an `Idempotency-Key` HTTP
   * header — same dedupe semantics as {@link GenerateSummaryRequest.idempotencyKey}.
   */
  idempotencyKey?: string;
}

/**
 * Body of `PATCH /api/v1/consultations/:id/summary/:summaryId` (OCC —
 * requires `If-Match`, handled at the transport layer, not in this body).
 * Mirrors `UpdateSummaryRequest` (`packages/applications/.../update-summary.request.ts`).
 */
export interface UpdateSummaryRequest {
  /** Updated summary content. */
  content?: string;
  /** Reason for the change. */
  changeReason?: string;
  /** Summary of what changed. */
  changeSummary?: string;
  /** Source of the change. */
  changeSource?: 'doctor_edit' | 'ai_regeneration' | 'system';
  /**
   * The clinician this edit belongs to — same rule as
   * {@link ApproveSummaryRequest.clinicianUserId}: REQUIRED when this client authenticates as a
   * SERVICE ACCOUNT or API key (400 `CLINICIAN_REQUIRED` otherwise), and refused for a human
   * caller who is not `SUPER_ADMIN` / `TENANT_ADMIN`. The gateway DTO has accepted it since
   * TASK-972; this type was missing it (TASK-1001).
   */
  clinicianUserId?: string;
}

/**
 * Body of `POST /api/v1/consultations/:id/summary/:contextItemId/approve` (OCC
 * — requires `If-Match`; see {@link ApproveSummaryOptions.ifMatch} on
 * `ConsultationSummariesResource.approve`). Mirrors `SummaryApprovalRequest`
 * (`packages/applications/.../summary-approval.request.ts`), plus the
 * TASK-972 `clinicianUserId` field the server-side lane of this same ticket
 * adds to that DTO.
 */
export interface ApproveSummaryRequest {
  /**
   * One-click clinician acknowledgement to sign past a safety FLAG. Recorded
   * as a `SAFETY_OVERRIDE` WORM audit event; no free-text justification
   * required.
   */
  overrideSafetyFlag?: boolean;
  /**
   * The clinician the approval is attested for — same rule as
   * {@link OpenConsultationRequest.clinicianUserId}: REQUIRED when this
   * client authenticates as a SERVICE ACCOUNT (400 `CLINICIAN_REQUIRED`
   * otherwise), and refused for a human caller who is not `SUPER_ADMIN` /
   * `TENANT_ADMIN` (400 otherwise; omit it to sign as yourself). A clinician
   * outside the tenant is a 404, not a 403 (`assertUserBelongsToTenant`).
   * The named clinician lands on `approvedBy`/the `SIGNED_NOTE` version; the
   * calling credential is recorded beside them as ACTOR in the WORM `ATTEST`
   * row (TASK-972 Lane 1).
   */
  clinicianUserId?: string;
}

/**
 * Response of `POST /api/v1/consultations/:id/summary/:contextItemId/approve`.
 * Mirrors the controller's inline `SummaryApprovalResponseDto`
 * (`apps/api/src/modules/consultation/consultation.controller.ts`).
 */
export interface SummaryApprovalResponse {
  /** Context item id of the approved summary. */
  contextItemId: string;
  approvalStatus: string;
  /** The clinician who approved — see {@link ApproveSummaryRequest.clinicianUserId}. */
  approvedBy: string;
  approvedAt: string;
}

// -----------------------------------------------------------------------------
// Consultation (minimal read — id validation for the P0.5 flow, NOT CRUD)
// -----------------------------------------------------------------------------

/**
 * The consultation lifecycle — the Prisma `ConsultationStatus` column, all 12 values.
 *
 * - live: `OPEN` → `PRIMED` → `RECORDING` → `DRAINING` (a stop drains the tail, it does not "revert")
 * - note produced: `DRAFT_PENDING_SENSORS`, `PENDING_REVIEW`, `TIMED_OUT`
 * - signed / closed: `SIGNED`, `CLOSED_COMPLETE` (after sign-off), `CLOSED_INCOMPLETE` (closed unsigned), `CLOSED` (legacy)
 * - `REOPENED` — a signed/closed consultation re-opened for amendment
 *
 * Only `OPEN`, `PRIMED`, `RECORDING` and `DRAINING` can take a recording; see
 * {@link ConsultationOpenResponse.recordable} (`./consultation-realtime`).
 *
 * @deprecated The twelve-value status is the pre-lifecycle vocabulary. The gateway now answers
 * `OPEN | RECORDING | PAUSED | STOPPED | APPROVED | CLOSED_COMPLETE | CLOSED_INCOMPLETE` plus a
 * separate `processing` marker when a call sends `X-Hope-Lifecycle: 2` (every call from
 * `hope.consultations.*` does) — see `ConsultationLifecycleStatus`. Removed in the release after next.
 */
export type ConsultationStatus =
  | 'OPEN'
  | 'PRIMED'
  | 'RECORDING'
  | 'DRAINING'
  | 'DRAFT_PENDING_SENSORS'
  | 'PENDING_REVIEW'
  | 'SIGNED'
  | 'TIMED_OUT'
  | 'CLOSED'
  | 'REOPENED'
  | 'CLOSED_COMPLETE'
  | 'CLOSED_INCOMPLETE';

/**
 * Response body of `GET /api/v1/consultations/:id` (`hope.consultations.get(id)`) — the same
 * PARTIAL VIEW of `ConsultationResponse` as {@link ConsultationOpenResponse} in
 * `./consultation-realtime`, now that this SDK has grown from an id-validation
 * check into the realtime lifecycle. `ConsultationResponse`
 * (`packages/applications/src/services/consultation/consultation/dto/consultation.response.ts`)
 * additionally carries `doctor` (`DoctorInfo`), `department` (`DepartmentInfo`), and
 * `contextItems` (`ContextItemResponse[]`, populated only when fetching a single consultation) —
 * still deliberately NOT typed here; use {@link ConsultationsResource.listContext} for context
 * items instead of expecting them inline.
 */
export interface ConsultationGetResponse {
  id: string;
  patientId: string;
  doctorId: string;
  departmentId?: string;
  /** `YYYY-MM-DD`. */
  appointmentDate: string;
  /**
   * Clinical lifecycle status — the single-sourced `ConsultationStatus`
   * column ( session state machine; the legacy `metadata.status`
   * tracker this field used to derive from is deleted). Defaults to
   * `'OPEN'` server-side for a freshly-created consultation.
   */
  status?: ConsultationStatus;
  /** The real lifecycle status and processing marker, present on every response regardless of the projected `status`. */
  lifecycle?: { status: ConsultationLifecycleStatus; processing: ConsultationProcessing };
  /** The PRIOR consultation, when this visit is a revisit or a referral — see `OpenConsultationRequest.parentConsultationId`. */
  parentConsultationId?: string;
  /**
   * The SPOKEN (source) language as DECLARED at open — e.g. `ml-en`, Malayalam-English code-switch;
   * absent = undeclared. It never chooses the note's language: that is the tenant's output-language
   * policy, English by default (TASK-1001).
   */
  language?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /**
   * Optimistic-concurrency row version (`_version`), returned by the gateway
   * (`ConsultationResponse.version`, documented there as "Read this to build the
   * `If-Match` header"). It is the operand {@link ConsultationsResource.close}
   * and the state-machine transition routes require — pass it straight through as
   * `options.ifMatch` and the SDK renders the strong validator for you.
   */
  version?: number;
  /**
   * The consultation's governing workflow run, derived from the persisted
   * `metadata.governingEngine` marker. `null` when the consultation is ungoverned. See
   * `ConsultationOpenResponse.governingRun` (`./consultation-realtime`) for the same field on
   * `open()`'s response.
   */
  governingRun: GoverningRunSummary | null;
}

// -----------------------------------------------------------------------------
// Responses
// -----------------------------------------------------------------------------

/**
 * `structuredData` on {@link ConsultationSummaryResponse} — summary metadata
 * including LLM info. Named separately from the anonymous inline type on the
 * source DTO (`packages/applications/.../summary.response.ts`) purely for
 * export ergonomics; the field set is unchanged.
 */
export interface ConsultationSummaryStructuredData {
  llmProvider?: string;
  modelName?: string;
  processingTimeMs?: number;
  dnaStyleId?: string;
  inputTokens?: number;
  outputTokens?: number;
  entities?: Record<string, unknown>[];
  cacheHit?: boolean;
  qualityScore?: number;
  promptResolvedFrom?: 'preferred' | 'department' | 'default';
  resolvedPromptId?: string;
}

/**
 * Response body for the v2 consultation summary read/write routes (`GET`
 * `/summary`, `/summary/latest`, `/summary/pre-summary/latest`; `PATCH`
 * `/summary/:summaryId`; the resolved value of an async job). Named
 * `ConsultationSummaryResponse` (not `SummaryResponse`) to avoid colliding
 * with the v1-compat `SummaryResponse` in `./summarization` — the source
 * DTO's class name is `SummaryResponse`
 * (`packages/applications/.../summary.response.ts`).
 */
export interface ConsultationSummaryResponse extends GuardrailResultFields {
  id: string;
  consultationId: string;
  type: 'summary' | 'pre_summary';
  content: string;
  /** Summary metadata including LLM info. */
  structuredData?: ConsultationSummaryStructuredData;
  createdAt: string;
  updatedAt: string;
  /**
   * Row version for optimistic concurrency, as the gateway's `SummaryResponse`
   * returns it ("Echo back as `If-Match: \"<version>\"` or `expectedVersion` on
   * PATCH"). Pass it as `options.ifMatch` to {@link ConsultationSummariesResource.approve}
   * or `summaries.update`; the SDK quotes it.
   */
  version?: number;
  /**
   * `summaries.latest` only — {@link ConsultationSummaryResponse.content} split at its heading lines
   * (`## Title`, `**Title**`, `**Title:**`; text before the first heading belongs to no section),
   * each section LOCATED by offsets into `content` and carrying the cross-section `duplicate` flags
   * computed over this final text. `content` itself is never altered by them. Absent when `content`
   * has fewer than two headed sections. Mirrors `SummaryResponse.sections`
   * (`packages/applications/.../summary.response.ts`).
   */
  sections?: ConsultationSummarySection[];
  /** `summaries.latest` only (TASK-1068) — the NOTE context item id (equals `id`). Absent on an older gateway. */
  noteId?: string;
  /**
   * `summaries.latest` only (TASK-1068) — the note's CONTENT version: 1 for the first draft, advancing
   * with each re-draft or edit of this encounter's note. Not the OCC counter {@link version}.
   */
  noteVersion?: number;
  /** `summaries.latest` only (TASK-1068) — the encounter the note belongs to. */
  encounterSeq?: number;
  /** `summaries.latest` only (TASK-1068) — why this note version exists. */
  reason?: NoteVersionReason;
  /**
   * `summaries.latest` only (TASK-1074) — the Key Findings of the note's encounter, offsets into
   * {@link ConsultationSummaryResponse.content}. `[]` = none; absent = an older gateway.
   */
  keyFindings?: KeyFinding[];
  /** `summaries.latest` only (TASK-1074) — the encounter `keyFindings` belong to (= {@link encounterSeq}). */
  keyFindingsEncounterSeq?: number;
}

/**
 * Why a stored note version exists (TASK-1068): `initial` (first version), `retry` (re-drafted after a
 * failed governing run), `resumed` (re-drafted after a resumed recording), `regenerated` (an explicit
 * regenerate, or a clinician/section edit), `review_resolved` (the version written under a review, once
 * the review is over). Mirrors `SummaryResponse.reason`.
 */
export type NoteVersionReason = 'initial' | 'retry' | 'resumed' | 'regenerated' | 'review_resolved';

/**
 * One headed section of a final note ({@link ConsultationSummaryResponse.sections}). Its body is
 * `content.slice(start, end)` — located, never copied. Mirrors `SummaryNoteSectionDto`.
 */
export interface ConsultationSummarySection {
  /**
   * The key of the consultation's document section with the same title (the key
   * `documents/sections` reports), else one derived from the heading (`Family History` →
   * `family_history`).
   */
  sectionKey: string;
  /** The heading as the note prints it, trailing colon dropped. */
  title: string;
  /** Offset in `content` where the body starts (after the heading line, leading whitespace skipped). */
  start: number;
  /** Offset in `content` where the body ends (exclusive, trailing whitespace excluded). */
  end: number;
  /** `duplicate` flags ONLY; offsets are section-LOCAL. Absent when nothing is flagged. */
  annotations?: ConsultationSummaryDuplicateAnnotation[];
}

/**
 * A run of at least two consecutive sentences of this section that an EARLIER section of the same
 * note already carries (normalised-equal, or word-token Jaccard >= 0.8 with identical numbers) — the
 * same rule, and the same shape, as the live note's `duplicate` annotation. A flag only: nothing was
 * dropped. Mirrors `SummaryDuplicateAnnotationDto`.
 */
export interface ConsultationSummaryDuplicateAnnotation {
  kind: 'duplicate';
  /** Offset within THIS SECTION's text — `content.slice(section.start, section.end)`. */
  start: number;
  /** Exclusive end within THIS SECTION's text. */
  end: number;
  /** The `sectionKey` of the earlier section that already carries the passage. */
  duplicateOf: string;
  /** That section's heading as the note prints it — prefer it when naming the section to a reader. */
  duplicateOfTitle?: string;
}

// -----------------------------------------------------------------------------
// Async jobs (consultation-job.controller.ts)
// -----------------------------------------------------------------------------

/** Lifecycle status of an async consultation job, as returned by `JobStatusResponse.status`. */
export type JobStatusType = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

/** Kind of async consultation job, as returned by `JobStatusResponse.type`. */
export type JobType = 'PRE_SUMMARY' | 'SUMMARY' | 'COMPREHENSIVE_SUMMARY' | 'NER';

/**
 * Response body of `POST /api/v1/consultations/:id/summary/async` and
 * `.../summary/pre-summary/async` (HTTP 200). Mirrors `AsyncJobResponseDto`
 * (`apps/api/src/modules/consultation/consultation.controller.ts`). Note
 * this DTO's `status` union (`pending|processing|completed|failed`) is
 * distinct from — and does not line up 1:1 with — the `JobStatusType` used
 * by `JobStatusResponse` below (`PENDING|RUNNING|COMPLETED|FAILED|CANCELLED`);
 * that mismatch exists in the gateway source, not introduced here.
 */
export interface AsyncJobResponse extends GuardrailResultFields {
  jobId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  consultationId: string;
  createdAt: string;
  /** Job progress percentage (0-100). */
  progress?: number;
  /** Job result (partial summary), present once available. */
  result?: Partial<ConsultationSummaryResponse>;
  /** Error message if the job failed. */
  errorMessage?: string;
}

/**
 * Response body of `GET /api/v1/consultations/jobs/:jobId` (HTTP 200) and
 * the parsed `data` payload of each `GET .../jobs/:jobId/stream` SSE frame
 * (see {@link JobStreamEvent}). Mirrors `JobStatusResponse`
 * (`packages/applications/src/services/consultation/jobs/dto/job.dto.ts`).
 *
 * The source DTO types `createdAt`/`startedAt`/`completedAt` as `Date` on
 * the server, but every transport here is JSON (`JSON.stringify`), which
 * serializes `Date` to an ISO-8601 string — so this SDK type declares them
 * as `string`, matching what actually arrives over the wire.
 */
export interface JobStatusResponse extends GuardrailResultFields {
  jobId: string;
  type: JobType;
  status: JobStatusType;
  /** Associated consultation ID. */
  consultationId?: string;
  /** Associated context item ID. */
  contextItemId?: string;
  /** Progress percentage 0-100. */
  progress: number;
  /** Current processing step. */
  currentStep?: string;
  /**
   * Result when completed. Shape varies by {@link JobType} (pre-summary /
   * summary / comprehensive-summary / NER each have their own internal
   * result interface server-side) — left as `unknown` rather than guessed at.
   */
  result?: unknown;
  /** Error message if failed. */
  error?: string;
  /** ISO-8601 job creation timestamp. */
  createdAt: string;
  /** ISO-8601 job start timestamp. */
  startedAt?: string;
  /** ISO-8601 job completion timestamp. */
  completedAt?: string;
  /** Owning tenant id (ownership check carry-through). */
  tenantId: string;
  /** Owning user id (ownership check carry-through). */
  userId: string;
}

/**
 * One parsed frame of `GET /api/v1/consultations/jobs/:jobId/stream` (SSE).
 * Derived from `ConsultationJobService.subscribeToJobUpdates`
 * (`packages/applications/src/services/consultation/jobs/consultation-job.service.ts`):
 * each Redis-published update — and the initial/terminal status — is emitted
 * as `data: JSON.stringify(currentStatus)`; an unknown `jobId` instead emits
 * `data: JSON.stringify({ error: 'Job not found', jobId })`. There is no
 * `event:` discriminator on the wire, so the client must distinguish the two
 * shapes by the presence of `error`.
 */
export type JobStreamEvent = JobStatusResponse | { error: string; jobId: string };

// -----------------------------------------------------------------------------
// Context items (consultation.controller.ts `:id/context` routes)
// -----------------------------------------------------------------------------

/**
 * `ContextItem.type` — the PLATFORM item type, mirroring the `ContextItemType`
 * enum (`packages/domains/src/enums/generated/ContextItemType.ts`).
 *
 * Distinct from, and NOT replaced by, {@link AddContextRequest.kindKey}: the
 * type says which substrate the item is stored on, the kind key says which
 * TENANT-DECLARED vocabulary entry it is an instance of. A schema-aware write
 * carries both.
 */
export type ContextItemType =
  | 'AUDIO_RECORDING'
  | 'WORKNOTE'
  | 'RAW_SUMMARY'
  | 'MODIFIED_SUMMARY'
  | 'PRE_SUMMARY'
  | 'NAMED_ENTITY'
  | 'TRANSCRIPT'
  | 'CASE_NOTE'
  | 'ATTACHMENT'
  | 'SIGNED_NOTE'
  | 'STRUCTURED';

/** `ContextItem.source` — who produced the item. Mirrors the `ContextItemSource` enum. */
export type ContextItemSource = 'USER' | 'AI' | 'SYSTEM' | 'TRANSCRIPTION';

/** Hard server-side cap on {@link AddContextRequest.content} (`CONTEXT_CONTENT_MAX_LENGTH`). */
export const CONTEXT_CONTENT_MAX_LENGTH = 200_000;

/**
 * Body of `POST /api/v1/consultations/:id/context`. Mirrors `AddContextRequest`
 * (`packages/applications/src/services/consultation/context/dto/add-context.request.ts`).
 *
 * The gateway validates this body with `whitelist + forbidNonWhitelisted`, so
 * an undeclared field rejects the whole request — this interface is closed on
 * purpose, and adding a field here without adding it to the server DTO first
 * produces a 400, not a silently ignored key.
 */
export interface AddContextRequest {
  /** Required. See {@link ContextItemType}. */
  type: ContextItemType;
  /** Content text. Required by the server for non-media types; capped at {@link CONTEXT_CONTENT_MAX_LENGTH}. */
  content?: string;
  /** Media id of an already-uploaded file (for `ATTACHMENT`). */
  mediaId?: string;
  /** DNA Writing Style id (summaries only). */
  dnaWritingStyleId?: string;
  /** Defaults to `'USER'` server-side. */
  source?: ContextItemSource;
  /** Free-form metadata. Convention: lab/exam attachments carry `{ subType: 'LAB_RESULT' }`. */
  metadata?: Record<string, unknown>;
  /**
   * The tenant-declared context kind this item instantiates — `kinds[].key` of
   * the tenant's pinned `ConsultationContextSchema` version, discoverable at
   * `GET /api/v1/tenants/me/context-schema`.
   *
   * Omitting it is the legacy path: no schema is consulted and the write
   * proceeds exactly as it did before the context-schema plane existed.
   */
  kindKey?: string;
  /**
   * Structured payload for a `STRUCTURED` kind, validated server-side against
   * that kind's `fields` sub-schema in the PINNED version.
   *
   * **Requires {@link kindKey}** — a payload with nothing to validate it
   * against is a 400, and `ConsultationsResource.addContext` refuses it
   * locally rather than letting you discover that in production.
   */
  payload?: Record<string, unknown>;
  /**
   * The context item this one was DERIVED from, used only to compute the loop
   * cascade depth. Never schema-validated; a bad or cross-tenant reference
   * degrades to depth 0 rather than failing the write.
   */
  derivedFromContextItemId?: string;
}

/**
 * Response body of `POST /api/v1/consultations/:id/context` (and the other
 * `:id/context*` reads, including {@link ConsultationsResource.listContext}). Mirrors
 * `ContextItemResponse`
 * (`packages/applications/src/services/consultation/context/dto/context-item.response.ts`).
 *
 * A genuine PARTIAL VIEW, in the same spirit as {@link ConsultationGetResponse}:
 * the server DTO additionally carries the media/derivative fields (`url`,
 * `mimeType`, `thumbnailUrl`), the `is*` classification booleans, and the
 * `audioRecordings` / `summaryMeta` / `namedEntities` / `versions` expansions.
 * Those model the transcript-and-summary surface this SDK does not otherwise
 * touch; reach for the fields below only.
 *
 * `kindKey` and `contextSchemaVersionId` ARE now present — the DTO mapper projects both, where
 * an earlier revision of this doc comment said they were absent. Read them back to confirm which
 * tenant-declared kind, and which schema version, an item was validated against — rather than
 * having to remember what you sent.
 */
export interface ContextItemResponse {
  id: string;
  consultationId: string;
  type: ContextItemType;
  source: ContextItemSource;
  content?: string;
  mediaId?: string;
  dnaWritingStyleId?: string;
  metadata?: Record<string, unknown>;
  /**
   * The kind key this item satisfies, from the tenant's pinned consultation context schema
   * (e.g. `vitals`, `previous_case_notes`). `null` for an item that names no kind — most
   * pre-schema and platform-authored items. Always present (never `undefined`); may be `null`.
   */
  kindKey: string | null;
  /**
   * The `ConsultationContextSchemaVersion` id this item was validated against, when {@link kindKey}
   * is set. `null` when `kindKey` is `null`. Always present (never `undefined`).
   */
  contextSchemaVersionId: string | null;
  /** Content-revision pointer. DISTINCT from {@link ContextItemResponse.version}. */
  currentVersionNumber: number;
  /** Row `_version`, the OCC counter. Echo back as `If-Match: "<version>"` on a PATCH. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

// -----------------------------------------------------------------------------
// TASK-1103 — consultation list / patient history, note versions, EMR sync
// -----------------------------------------------------------------------------

/** Status of a note version's EMR-sync record. */
export type ExternalSyncStatus = 'COMMITTED' | 'FAILED' | 'ISOLATED';

/** One target's EMR-sync status on a note version (`ExternalSyncEntryResponse`). */
export interface ExternalSyncEntry {
  target: string;
  status: ExternalSyncStatus;
  /** ISO 8601. */
  syncedAt: string;
  externalRef: string | null;
}

/** `ConsultationResponse.noteSync` — sync state of the current note at its NEWEST version. */
export interface ConsultationNoteSync {
  contextItemId: string;
  versionNumber: number;
  /** Empty when that version was never synced. */
  targets: ExternalSyncEntry[];
}

/**
 * A row of `GET consultations` / `GET consultations/patient/:patientId/history`. A PARTIAL VIEW of
 * the gateway's `ConsultationResponse`, like {@link ConsultationGetResponse}, plus `noteSync`.
 */
export interface ConsultationListItem extends Omit<ConsultationGetResponse, 'governingRun'> {
  /** The EMR-sync state of the current note's newest version; `null` when there is no note yet. */
  noteSync?: ConsultationNoteSync | null;
}

/** An offset page (`PaginatedConsultationResponse`): `count` is the TOTAL matching rows. */
export interface PaginatedConsultations {
  data: ConsultationListItem[];
  count: number;
  page: number;
  limit: number;
}

/** The query of `GET consultations/patient/:patientId/history` (and the base of {@link ListConsultationsQuery}). */
export interface PatientHistoryQuery {
  /** REQUIRED for a service account ({@link ClinicianRequiredError} locally). A bearer user never sends it. */
  clinicianUserId?: string;
  /** Earliest appointment date, inclusive, `YYYY-MM-DD`. */
  from?: string;
  /** Latest appointment date, inclusive, `YYYY-MM-DD`; not before `from` (400 `DATE_RANGE_INVALID`). */
  to?: string;
  departmentId?: string;
  /** Sent as a repeated parameter. */
  status?: readonly ConsultationLifecycleStatus[];
  /** `field:asc|desc` from the gateway allow-list. */
  sort?: string;
  /** 1-based. */
  page?: number;
  /** 1..100. */
  limit?: number;
}

/** The query of `GET consultations`. */
export interface ListConsultationsQuery extends PatientHistoryQuery {
  patientId?: string;
  processing?: ConsultationProcessing;
  /** APPROXIMATE: matches a consultation if ANY of its encounters has the type. */
  visitType?: string;
  /** 2-64 chars over external reference, patient id, department and doctor name. Never note content. */
  q?: string;
}

/** A version of a context item / note (`ContextItemVersionResponse`). */
export interface ContextItemVersionResponse {
  id: string;
  contextItemId: string;
  versionNumber: number;
  content?: string;
  contentDiff?: string;
  changeReason?: string;
  changeSummary?: string;
  changedBy?: string;
  changeSource?: string;
  fieldChanges?: Record<string, unknown>;
  createdAt: string;
  /** EMR-sync status of THIS version per target; empty when never synced. */
  externalSync: ExternalSyncEntry[];
}

/** `GET :id/summary/:contextItemId/diff` (`VersionDiffResponse`). */
export interface VersionDiffResponse {
  contextItemId: string;
  from: ContextItemVersionResponse;
  to: ContextItemVersionResponse;
}

/** Body of `PUT :id/summary/:contextItemId/versions/:versionNumber/external-sync`. */
export interface SetExternalSyncRequest {
  /** Target system slug, `^[a-z][a-z0-9-]{1,31}$`. One status is kept per (version, target). */
  target: string;
  status: ExternalSyncStatus;
  /** ISO 8601. */
  syncedAt: string;
  /** The target's own id for the note, at most 128 chars. NEVER patient data. */
  externalRef?: string;
}

/** The PUT answer. */
export interface ExternalSyncResponse extends ExternalSyncEntry {
  versionNumber: number;
}
