/**
 * Consultation lifecycle wire vocabulary shared by the gateway, the admin console and both SDKs:
 * the seven-value status, the orthogonal processing marker, lifecycle events, capture/stop
 * results, feedback, the activity (history) read model and attachments. Pure types and const
 * arrays — no runtime dependencies.
 */

export const CONSULTATION_STATUSES = [
  'OPEN',
  'RECORDING',
  'PAUSED',
  'STOPPED',
  'APPROVED',
  'CLOSED_COMPLETE',
  'CLOSED_INCOMPLETE',
] as const;
export type ConsultationStatus = (typeof CONSULTATION_STATUSES)[number];

export const CONSULTATION_PROCESSING = [
  'IDLE',
  'FINALIZING_TRANSCRIPT',
  'SUMMARIZING',
  'PROCESSING_ATTACHMENT',
  'AWAITING_REVIEW',
  'FAILED',
] as const;
export type ConsultationProcessing = (typeof CONSULTATION_PROCESSING)[number];

export const CONSULTATION_CLOSED_REASONS = ['AUTO', 'MANUAL', 'APPROVED'] as const;
export type ConsultationClosedReason = (typeof CONSULTATION_CLOSED_REASONS)[number];

/** The pre-lifecycle twelve-value status, as spoken by older clients. */
export type LegacyConsultationStatus =
  | 'OPEN'
  | 'RECORDING'
  | 'DRAFT_PENDING_SENSORS'
  | 'PENDING_REVIEW'
  | 'SIGNED'
  | 'CLOSED'
  | 'REOPENED'
  | 'PRIMED'
  | 'DRAINING'
  | 'TIMED_OUT'
  | 'CLOSED_COMPLETE'
  | 'CLOSED_INCOMPLETE';

/** The `processingReason` a finished, ready-to-read note carries while `processing` is IDLE. */
export const NOTE_READY_REASON = 'NOTE_READY';

/**
 * TASK-1101: manual summary trigger. STOPPED + IDLE + this reason = the final transcript is in and no note
 * has been requested yet. NOT a ready note: {@link isNoteReady} stays false. The pre-4.x (twelve-value)
 * projection keeps this state as `DRAINING`.
 */
export const TRANSCRIPT_READY_REASON = 'TRANSCRIPT_READY';

/** How the note is started after a stop: by the clinician's request (`manual`) or by the stop itself. */
export type SummaryTriggerMode = 'manual' | 'auto_on_stop';
export type SummaryTriggerSource = 'department' | 'tenant' | 'system' | 'code-default';
/** `ConsultationResponse.summaryTrigger`; `null` when the gateway reports none. */
export interface ConsultationSummaryTrigger {
  mode: SummaryTriggerMode;
  source: SummaryTriggerSource;
}

/** The `code` of the 409 a manual-mode `summary/async` answers while capture is still live. */
export const CONSULTATION_NOT_STOPPED_CODE = 'CONSULTATION_NOT_STOPPED';

/** STOPPED, transcript final, no note requested yet (manual mode). Distinct from {@link isNoteReady}. */
export function isTranscriptReadyForNote(state: {
  status: string;
  processing: string;
  processingReason?: string | null;
}): boolean {
  return state.status === 'STOPPED' && state.processing === 'IDLE' && state.processingReason === TRANSCRIPT_READY_REASON;
}

/**
 * TASK-1050 (README §9.7.5, §9.8.1): a guardrail `block` inside a consultation is a resumable HOLD —
 * `status` PAUSED, `processing` AWAITING_REVIEW, this reason, the notice id recorded. Resolved by
 * `POST consultations/:id/guardrail-hold/resume` or `approve` with `resolveHold`.
 */
export const GUARDRAIL_HOLD_REASON = 'GUARDRAIL_HOLD';

/**
 * TASK-1050 (README §9.8.1): the cloud-egress pseudonymiser was unavailable, so nothing was sent to the
 * cloud model. A privacy hold (not a safety verdict), resumable exactly like {@link GUARDRAIL_HOLD_REASON}.
 */
export const EGRESS_REDACTION_UNAVAILABLE_REASON = 'EGRESS_REDACTION_UNAVAILABLE';

/** The `processingReason`s of a resumable hold. `processingReason` stays an open string column otherwise. */
export const GUARDRAIL_HOLD_PROCESSING_REASONS = [GUARDRAIL_HOLD_REASON, EGRESS_REDACTION_UNAVAILABLE_REASON] as const;
export type GuardrailHoldProcessingReason = (typeof GUARDRAIL_HOLD_PROCESSING_REASONS)[number];

export function isGuardrailHoldReason(reason: string | null | undefined): reason is GuardrailHoldProcessingReason {
  return typeof reason === 'string' && (GUARDRAIL_HOLD_PROCESSING_REASONS as readonly string[]).includes(reason);
}

export interface NormalizedConsultationState {
  status: ConsultationStatus;
  processing: ConsultationProcessing;
  processingReason?: string | null;
}

/**
 * A note is ready to read when the consultation is STOPPED and either processing is IDLE with the
 * NOTE_READY reason, or AWAITING_REVIEW (a human must look). Never infer it from `status` alone. A guardrail
 * hold is AWAITING_REVIEW too, but its note was blocked or withheld, so it is never "ready" (TASK-1050).
 */
export function isNoteReady(state: {
  status: string;
  processing: string;
  processingReason?: string | null;
}): boolean {
  return (
    state.status === 'STOPPED' &&
    ((state.processing === 'IDLE' && state.processingReason === NOTE_READY_REASON) ||
      (state.processing === 'AWAITING_REVIEW' && !isGuardrailHoldReason(state.processingReason)))
  );
}

/** Legacy value -> the status and the processing marker it implied. */
export const LEGACY_STATUS_MAP: Readonly<
  Record<LegacyConsultationStatus, NormalizedConsultationState>
> = {
  OPEN: { status: 'OPEN', processing: 'IDLE' },
  PRIMED: { status: 'OPEN', processing: 'IDLE' },
  REOPENED: { status: 'OPEN', processing: 'IDLE' },
  RECORDING: { status: 'RECORDING', processing: 'IDLE' },
  DRAINING: { status: 'STOPPED', processing: 'FINALIZING_TRANSCRIPT' },
  DRAFT_PENDING_SENSORS: { status: 'STOPPED', processing: 'SUMMARIZING' },
  PENDING_REVIEW: { status: 'STOPPED', processing: 'IDLE', processingReason: NOTE_READY_REASON },
  SIGNED: { status: 'APPROVED', processing: 'IDLE' },
  TIMED_OUT: { status: 'CLOSED_INCOMPLETE', processing: 'IDLE' },
  CLOSED: { status: 'CLOSED_COMPLETE', processing: 'IDLE' },
  CLOSED_COMPLETE: { status: 'CLOSED_COMPLETE', processing: 'IDLE' },
  CLOSED_INCOMPLETE: { status: 'CLOSED_INCOMPLETE', processing: 'IDLE' },
};

/**
 * Normalise a status string from either vocabulary. An explicit `processing` wins over the one
 * the legacy value implied. Returns null for a value in neither vocabulary.
 */
export function normalizeLegacyConsultationStatus(
  value: string,
  processing?: ConsultationProcessing,
): NormalizedConsultationState | null {
  const legacy = Object.prototype.hasOwnProperty.call(LEGACY_STATUS_MAP, value)
    ? LEGACY_STATUS_MAP[value as LegacyConsultationStatus]
    : undefined;
  if (legacy) {
    return {
      ...legacy,
      processing: processing ?? legacy.processing,
      // An explicit processing value replaces the one the legacy value implied, reason included.
      ...(processing && processing !== legacy.processing ? { processingReason: undefined } : {}),
    };
  }
  if ((CONSULTATION_STATUSES as readonly string[]).includes(value)) {
    return { status: value as ConsultationStatus, processing: processing ?? 'IDLE' };
  }
  return null;
}

// ── Lifecycle events ────────────────────────────────────────────────────────────────────────

export const LIFECYCLE_EVENT_TYPES = [
  'opened',
  'encounter_appended',
  'started',
  'paused',
  'stopped',
  'transcript_final',
  'processing_changed',
  'approved',
  'closed',
  'reopened',
  // TASK-1105 — capture ownership (exclusive capture lock), see CAPTURE_LIFECYCLE_EVENT_TYPES.
  'capture_taken_over',
  'capture_released',
] as const;
export type LifecycleEventType = (typeof LIFECYCLE_EVENT_TYPES)[number];

/**
 * TASK-1105 — the capture-ownership events, published only while the tenant's
 * `consultation.capture.exclusive` is on. State-only like every lifecycle frame: they carry no
 * session id, user id or holder detail beyond the consultation (read `captureHeld` on the frame,
 * or `capture` on `GET consultations/:id`).
 *
 * - `capture_taken_over` — a `start { takeover: true }` claimed the capture from another live
 *   holder (AC-4). Published even when the status did not change (RECORDING → RECORDING).
 * - `capture_released` — the lease was released (AC-8) where no `stopped` / `closed` / `approved`
 *   frame already says so (e.g. the holder's WS session finalized).
 *
 * Never delivered to webhooks (owner PB-2): the webhook egress allow-list is its own copy of the
 * pre-TASK-1105 names (`webhook-delivery.processor.ts`) and must not gain these two.
 */
export const CAPTURE_LIFECYCLE_EVENT_TYPES = ['capture_taken_over', 'capture_released'] as const satisfies readonly LifecycleEventType[];
export type CaptureLifecycleEventType = (typeof CAPTURE_LIFECYCLE_EVENT_TYPES)[number];

export interface LifecycleEvent {
  type: LifecycleEventType;
  consultationId: string;
  status: ConsultationStatus;
  processing: ConsultationProcessing;
  processingReason?: string;
  closedReason?: ConsultationClosedReason;
  encounterSeq?: number;
  /**
   * TASK-1105 (AC-9) — whether a live capture lease is held on the consultation. Present ONLY while
   * the tenant's `consultation.capture.exclusive` is on; absent otherwise (the frame is then
   * byte-identical to the pre-TASK-1105 one).
   */
  captureHeld?: boolean;
  version: number;
  at: string;
  seq: number;
}

// ── Capture / stop / consultation response additions ───────────────────────────────────────

export interface CaptureState {
  consultationId: string;
  status: ConsultationStatus;
  processing: ConsultationProcessing;
  encounterSeq: number;
  sessionId?: string;
  /** TASK-1100 — the capture-group start echo (`CaptureGroupStartEcho`): the member sessions bound. Absent on a single-id start. */
  sessionIds?: string[];
  /** TASK-1100 — the capture group those sessions share. Absent on a single-id start. */
  captureGroupId?: string;
  recording: boolean;
  paused: boolean;
  /** TASK-1105 (AC-9) — as on {@link LifecycleEvent.captureHeld}: present only while exclusive capture is on. */
  captureHeld?: boolean;
  version: number;
  updatedAt: string;
}

export interface StopResult extends CaptureState {
  finalTranscript: {
    state: 'complete' | 'pending';
    contextItemId: string | null;
    versionNumber: number | null;
    segmentCount: number;
    lastSegmentSeq: number;
  };
}

export interface EncounterSummary {
  seq: number;
  visitType: string;
  externalRef: string | null;
  startedAt: string;
  endedAt: string | null;
  recordingStartMs: number | null;
  recordingEndMs: number | null;
}

export interface ApprovalSummary {
  id: string;
  approvedAt: string;
  approvedBy: string;
  snapshotHash: string;
  itemCount: number;
}

/** Fields the lifecycle adds to the consultation response. */
export interface ConsultationLifecycleFields {
  processing: ConsultationProcessing;
  processingReason: string | null;
  /** TASK-1101: how the note is started after a stop. Absent or `null` on an older gateway. */
  summaryTrigger?: ConsultationSummaryTrigger | null;
  lastActivityAt: string;
  autoCloseAt: string | null;
  reopenCount: number;
  closedReason: ConsultationClosedReason | null;
  closedAt: string | null;
  reopenAllowed: boolean;
  currentEncounterSeq: number;
  encounters: EncounterSummary[];
  approval: ApprovalSummary | null;
  recordable?: boolean;
  encounterAppended?: boolean;
  /**
   * TASK-1105 (AC-9) — the capture lease as the caller may see it, so a tab that opens late can
   * render "recording active in another window" without waiting for a frame. Present only while
   * the tenant's `consultation.capture.exclusive` is on.
   */
  capture?: ConsultationCaptureView;
}

// ── Exclusive capture lock / stop is final (TASK-1105) ─────────────────────────────────────

/**
 * The 409s of the exclusive capture lock (setting `consultation.capture.exclusive`) and of
 * "stop is final" (setting `consultation.capture.stopIsFinal`). Both tenant-scoped, default off;
 * only `start` (and its deprecated `recording/start` alias) answers them.
 *
 * | Code | When | Body |
 * |---|---|---|
 * | `CONSULTATION_CAPTURE_HELD` | `start` while another live holder (another session / capture group, or — for a start with no `sessionId` — another principal) holds the lease, without `takeover: true` | {@link CaptureHeldConflictBody} |
 * | `CONSULTATION_STOP_FINAL` | `start` on a STOPPED consultation with no staged next encounter | {@link StopFinalConflictBody} |
 *
 * A consultation of another tenant stays 404; a holder is never computed for it.
 */
export const CAPTURE_LOCK_ERROR_CODES = {
  CONSULTATION_CAPTURE_HELD: 'CONSULTATION_CAPTURE_HELD',
  CONSULTATION_STOP_FINAL: 'CONSULTATION_STOP_FINAL',
} as const;
export type CaptureLockErrorCode = (typeof CAPTURE_LOCK_ERROR_CODES)[keyof typeof CAPTURE_LOCK_ERROR_CODES];

/**
 * Which kind of credential holds the capture (owner PB-1: the clinical credential-class
 * vocabulary, `ClinicalCredentialClass` in `@arcaai/applications`, not a second spelling).
 */
export const CAPTURE_HOLDER_CREDENTIAL_CLASSES = ['jwt', 'service-account', 'api-key'] as const;
export type CaptureHolderCredentialClass = (typeof CAPTURE_HOLDER_CREDENTIAL_CLASSES)[number];

/**
 * TASK-1105 (AC-3) — who holds the capture, as a refused caller may learn it. An ALLOW-LIST: no
 * session id, capture-group id, user id, name, device or any PHI ever appears here. Serialise it
 * by picking {@link CAPTURE_HELD_HOLDER_KEYS}, never by spreading a lease record.
 */
export interface CaptureHeldHolder {
  /** ISO-8601 — when the holder first claimed the lease. */
  heldSince: string;
  /** ISO-8601 — when the lease lapses unless renewed. `null` when the holder was DERIVED from a live binding because Redis was unavailable (AC-10). */
  leaseExpiresAt: string | null;
  /** `null` when the holder was derived (AC-10) and its credential is not known. */
  credentialClass: CaptureHolderCredentialClass | null;
  /** `true` iff the caller's credential principal (class AND principal id) is the holder's (AC-6, AC-11). */
  heldByCaller: boolean;
  /** The consultation's status at the refusal. */
  status: ConsultationStatus;
}

/** The exact key set of {@link CaptureHeldHolder}, in wire order. */
export const CAPTURE_HELD_HOLDER_KEYS = [
  'heldSince',
  'leaseExpiresAt',
  'credentialClass',
  'heldByCaller',
  'status',
] as const satisfies readonly (keyof CaptureHeldHolder)[];

/** 409 body of a `start` refused by the lease. Retry with `takeover: true` to take the capture over. */
export interface CaptureHeldConflictBody {
  code: typeof CAPTURE_LOCK_ERROR_CODES.CONSULTATION_CAPTURE_HELD;
  message: string;
  holder: CaptureHeldHolder;
}

/** 409 body of a `start` refused because stop is final. `open` the consultation (next encounter) or `reopen` it. */
export interface StopFinalConflictBody {
  code: typeof CAPTURE_LOCK_ERROR_CODES.CONSULTATION_STOP_FINAL;
  message: string;
  status: 'STOPPED';
}

/** `ConsultationLifecycleFields.capture` — the lease as seen by the reader. Optional fields are absent when `held` is false. */
export interface ConsultationCaptureView {
  held: boolean;
  heldSince?: string;
  leaseExpiresAt?: string;
  heldByCaller?: boolean;
}

/**
 * The STT WebSocket close a session receives when its capture was TAKEN OVER (`start` with
 * `takeover: true` by another session, or a renew that found the lease held by another holder).
 * Same code as any supersede (4409); the reason tells a takeover apart from a plain re-bind.
 */
export const CAPTURE_TAKEN_OVER_CLOSE_CODE = 4409;
export const CAPTURE_TAKEN_OVER_CLOSE_REASON = 'CAPTURE_TAKEN_OVER';

// ── Feedback ────────────────────────────────────────────────────────────────────────────────

export const FEEDBACK_RATINGS = ['up', 'down', 'cleared'] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

export const FEEDBACK_TARGET_KINDS = [
  'NOTE',
  'SECTION',
  'SEGMENT',
  'ENTITY',
  'TRANSCRIPT',
  'RECAP',
] as const;
export type FeedbackTargetKind = (typeof FEEDBACK_TARGET_KINDS)[number];

export interface FeedbackTarget {
  kind: FeedbackTargetKind;
  contextItemId: string;
  versionNumber?: number;
  sectionKey?: string;
  documentKey?: string;
  entityRef?: string;
}

/** Tenant-configurable reason code; the effective list comes from settings. */
export type FeedbackReasonCode = string & { readonly __feedbackReasonCode?: never };

export const DEFAULT_FEEDBACK_REASON_CODES: readonly FeedbackReasonCode[] = [
  'missing_information',
  'wrong_medication_or_dose',
  'wrong_patient_detail',
  'made_something_up',
  'wrong_section',
  'too_long',
  'wrong_language',
];

// ── Attachments ─────────────────────────────────────────────────────────────────────────────

export const ATTACHMENT_KINDS = ['document', 'image', 'audio', 'case_note'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

export const ATTACHMENT_STATUSES = [
  'INTENT',
  'UPLOADED',
  'PROCESSING',
  'READY',
  'FAILED',
  'EXPIRED',
] as const;
export type AttachmentStatus = (typeof ATTACHMENT_STATUSES)[number];

export interface AttachmentIntentResponse {
  attachmentId: string;
  status: 'INTENT';
  kind: AttachmentKind;
  uploadMode: string;
  uploadUrl: string | null;
  uploadMethod: 'PUT';
  uploadHeaders: Record<string, string>;
  uploadExpiresAt: string;
  intentExpiresAt: string;
  maxSizeBytes: number;
}

export interface AttachmentCompleteResponse {
  attachmentId: string;
  status: 'READY' | 'PROCESSING';
  kind: AttachmentKind;
  mime: string;
  sizeBytes: number;
  sha256: string;
  mediaId: string | null;
  contextItemId: string | null;
  transcriptionJobId?: string;
}

// ── Activity (history) read model ──────────────────────────────────────────────────────────

export const ACTIVITY_KINDS = [
  'TRANSCRIPT_SEGMENT',
  'FULL_TRANSCRIPT',
  'NOTE',
  'PRE_SUMMARY',
  'CASE_NOTE',
  'ATTACHMENT',
  'RECORDING',
  'FACT_LEDGER',
  'ENCOUNTER_RECAP',
  'STRUCTURED',
  'FEEDBACK',
  'LIFECYCLE',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export interface EncounterBlock {
  seq: number;
  visitType: string;
  externalRef: string | null;
  startedAt: string;
  endedAt: string | null;
  recordingStartMs: number | null;
  recordingEndMs: number | null;
  gapAfter?: { fromAt: string; toAt: string; durationMs: number };
}

export interface RunSummary {
  runId: string;
  workflowSlug: string;
  workflowVersion: number | string;
  agentSlug: string;
  agentVersion: number | string;
  model: string;
  provider: string;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  contextUsed: number;
  contextWindow: number;
  costMicros: number | null;
  costBasis: string | null;
  stopReason: string | null;
  startedAt: string;
  /** TASK-1078 — the workflow node that ran (absent on an older gateway). */
  nodeId?: string;
  nodeLabel?: string;
  /** TASK-1078 — the run's outcome, derived from its recorded status. */
  outcome?: RunOutcome;
  /** TASK-1078 — the recorded run status (`OK` | `ERROR` | `DEGRADED` | `TIMEOUT` | `SKIPPED`). */
  status?: string;
  endedAt?: string | null;
}

/** TASK-1078 — a run's outcome: OK = succeeded, DEGRADED = degraded, ERROR / TIMEOUT = failed, SKIPPED = skipped. */
export const RUN_OUTCOMES = ['succeeded', 'degraded', 'failed', 'skipped'] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** TASK-1078 — the guardrail-outcome feed filter. `open` = an OPEN (unacknowledged, unresolved) notice marks the item. */
export const ACTIVITY_GUARDRAIL_FILTERS = ['warned', 'blocked', 'open'] as const;
export type ActivityGuardrailFilter = (typeof ACTIVITY_GUARDRAIL_FILTERS)[number];

/** TASK-1078 — one guardrail notice marking a feed item, with its acknowledgement (no content). */
export interface ActivityItemGuardrailNotice {
  noticeId: string;
  type: string;
  /** `OPEN` | `ACKNOWLEDGED` | `RESOLVED`. */
  status: string;
  requiresAcknowledgement: boolean;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolution: string | null;
  resolvedAt: string | null;
}

export interface ActivityRunRecord extends RunSummary {
  id: string;
  nodeId: string;
  nodeLabel?: string;
  activityKind: string;
  outputCap: number | null;
  deployment: string | null;
  endedAt: string;
  versionNumber: number;
}

export interface ItemVersionSummary {
  versionNumber: number;
  changeSource: string;
  changedBy: string | null;
  /**
   * TASK-1079 — `changedBy` as a reader sees it: a user's name, a service account's display name,
   * `System` for platform writes; null when it cannot be resolved. Absent on an older gateway.
   */
  changedByName?: string | null;
  changeReason?: string | null;
  /**
   * TASK-1079 r9 — a human-readable note on what this version changed, e.g. "Encounter 1 transcript",
   * "Append 2nd encounter transcript" on the full transcript. Null on a recorded version without one;
   * absent on an older gateway and on a synthesized version.
   */
  changeNote?: string | null;
  createdAt: string;
  /**
   * TASK-1079 — true when no version row was recorded for this (current) version and the item
   * itself is served in its place ("no recorded history"). Absent on a recorded version.
   */
  synthesized?: boolean;
}

export interface ItemVersionDetail extends ItemVersionSummary {
  contextItemId: string;
  content: string | null;
  mediaId?: string | null;
}

/**
 * TASK-1074 (key-findings contract) — one Key Finding of an encounter, served WITH that encounter's
 * note (`summary/latest`, history NOTE items). `start`/`end` index the note content it is served
 * with and are absent when that content does not carry the mention; `sectionKey` names the section.
 */
export interface KeyFinding {
  text: string;
  type: string;
  start?: number;
  end?: number;
  sectionKey?: string;
}

export interface ActivityItemEntry {
  entryType: 'item';
  id: string;
  kind: ActivityKind;
  encounterSeq: number | null;
  occurredAt: string;
  source: string;
  actor?: { userId: string; credentialClass?: string };
  latestVersion: {
    number: number;
    content?: string | null;
    mediaId?: string | null;
    changeSource: string;
    changedBy: string | null;
    /** TASK-1079 — `changedBy` as a display name (see `ItemVersionSummary.changedByName`). */
    changedByName?: string | null;
    createdAt: string;
  };
  versionCount: number;
  edited: boolean;
  lastEditedAt?: string;
  versions?: ItemVersionSummary[];
  run?: RunSummary;
  feedback?: { up: number; down: number };
  segment?: { seq: number; speaker: string | null; t0Ms: number; t1Ms: number };
  media?: { mediaId: string; url?: string; durationMs?: number };
  /** TASK-1050 — the item's guardrail marker (`ContextItem.guardrailStatus`); absent on an older gateway. */
  guardrailStatus?: 'CLEAN' | 'WARNED' | 'BLOCKED' | 'WITHHELD';
  /** TASK-1078 — the guardrail notices that mark this item, with their acknowledgement; absent = none or unavailable. */
  guardrailNotices?: ActivityItemGuardrailNotice[];
  /**
   * TASK-1074 — NOTE items only: this note's own encounter's Key Findings, located in
   * `latestVersion.content`. `[]` = none; absent = unavailable (an older gateway — keep any cache).
   */
  keyFindings?: KeyFinding[];
  /** TASK-1074 — the encounter `keyFindings` belong to (= this item's `encounterSeq`). */
  keyFindingsEncounterSeq?: number;
  /**
   * TASK-1092 N7 — the item's metadata markers; absent when it carries none (or on an older gateway).
   * `subType: 'LIVE_SOAP_SNAPSHOT'` marks the live-note snapshot, which is filed as a PRE_SUMMARY item
   * but is the note, not a pre-summary.
   */
  metadata?: ActivityItemMetadata;
  /** TASK-1143 — admin plane: where this moment plays on the recording timeline; absent outside a recorded part. */
  recordingOffsetMs?: number;
}

/** TASK-1092 N7 — the metadata markers a history item entry serves (a fixed subset, never the whole `_metadata`). */
export interface ActivityItemMetadata {
  subType?: string;
}

export interface ActivitySegmentRunEntry {
  entryType: 'segment_run';
  runId: string;
  encounterSeq: number;
  firstSeq: number;
  lastSeq: number;
  count: number;
  t0Ms: number;
  t1Ms: number;
  speakers: string[];
  occurredAt: string;
  preview: string;
  edited: boolean;
  /** TASK-1143 — admin plane: where the run's first segment plays; absent outside a recorded part. */
  recordingOffsetMs?: number;
}

export interface ActivityFeedbackEntry {
  entryType: 'feedback';
  id?: string;
  occurredAt?: string;
  rating: FeedbackRating | null;
  reasonCodes: FeedbackReasonCode[];
  comment: string | null;
  target: FeedbackTarget | null;
  actor: { userId: string; credentialClass?: string };
  clientApp?: string;
  surface?: string;
  provenance?: Record<string, unknown>;
  /** TASK-1143 — admin plane: where this moment plays on the recording timeline; absent outside a recorded part. */
  recordingOffsetMs?: number;
}

export interface ActivityLifecycleEntry {
  entryType: 'lifecycle';
  at: string;
  type: LifecycleEventType | string;
  actor?: { userId: string; credentialClass?: string };
  /** TASK-1143 — admin plane: the actor's display name; null when unresolvable. */
  actorName?: string | null;
  closedReason?: string;
  /** TASK-1143 — admin plane: on a `processing_changed` entry, the state it moved to. */
  status?: ConsultationStatus;
  processing?: ConsultationProcessing;
  processingReason?: string;
  encounterSeq?: number;
  /** TASK-1143 — admin plane: where this moment plays on the recording timeline; absent outside a recorded part. */
  recordingOffsetMs?: number;
}

/**
 * TASK-1143 — admin plane: a file that never became a context item (a FAILED upload or an EXPIRED
 * intent), which the feed's `ATTACHMENT` items therefore cannot show. Listed under the `ATTACHMENT`
 * kind. No file name: read `GET admin/consultations/:id/attachments` for it.
 */
export interface ActivityAttachmentFailureEntry {
  entryType: 'attachment_failure';
  attachmentId: string;
  occurredAt: string;
  kind: AttachmentKind;
  status: 'FAILED' | 'EXPIRED';
  failureCode: string | null;
  encounterSeq: number | null;
  actor?: { userId: string };
  actorName?: string | null;
  recordingOffsetMs?: number;
}

export type ActivityEntry =
  | ActivityItemEntry
  | ActivitySegmentRunEntry
  | ActivityFeedbackEntry
  | ActivityLifecycleEntry
  | ActivityAttachmentFailureEntry;

export interface Aggregates {
  aiRunCount: number;
  tokensIn: number;
  tokensOut: number;
  costMicros: number;
  costBasis: string[];
  editedItems: number;
  feedbackUp: number;
  feedbackDown: number;
}

export interface ConsultationActivityPage {
  consultationId: string;
  status: ConsultationStatus;
  processing: ConsultationProcessing;
  processingReason?: string;
  encounters: EncounterBlock[];
  items: ActivityEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  aggregates?: Aggregates;
}

/** A source a recap line cites: a transcript segment (seekable via `t0Ms`) or an attachment. */
export interface RecapCitation {
  itemId: string;
  versionNumber: number;
  label: string;
  kind: 'segment' | 'attachment';
  t0Ms?: number;
}

export interface RecapLine {
  text: string;
  citations: RecapCitation[];
}

/** The six fixed recap keys, in display order. */
export const RECAP_SECTION_KEYS = ['reason', 'findings', 'medicines', 'sent_for', 'since_then', 'still_open'] as const;
export type RecapSectionKey = (typeof RECAP_SECTION_KEYS)[number];

export interface EncounterRecap {
  encounterSeq: number;
  contextItemId: string;
  versionNumber: number;
  text: string;
  sections?: Array<{ key: string; label?: string; text: string; lines?: RecapLine[] }>;
  generatedAt: string;
  ledgerContextItemId: string;
}
