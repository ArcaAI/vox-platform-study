/**
 * TASK-1101 — the vocabulary of the manual "Generate summary" trigger, shared by every site that
 * gates on it (stop restore, auto pipeline, re-finalisation, live handoff, governed settle).
 *
 * Frozen contract (ticket README §Design):
 *  - `processingReason = 'TRANSCRIPT_READY'` — STOPPED, the final transcript is in, no note yet;
 *  - handoff `pendingReason = 'SUMMARY_TRIGGER_MANUAL'` — a governed run is held until released;
 *  - re-finalise outcome reason `'manual-trigger'`;
 *  - 409 `CONSULTATION_NOT_STOPPED` — a note requested while capture is live, in manual mode;
 *  - summary request trigger `'MANUAL_REQUEST'`.
 *
 * `TRANSCRIPT_READY_REASON` is mirrored into `@arcaai/types` by the SDK lane (L4); this package keeps
 * its own copy beside `NOTE_READY_REASON` (`lifecycle/legacy-status-projection.ts`) so the gateway
 * does not wait on that lane.
 */
import type { SummaryTriggerMode } from '@arcaai/domains';
import {
  isConsultationSummaryTriggerMode,
  type ConsultationSummaryTriggerMode,
} from '../../settings-registry/descriptors/consultation-summary-trigger.descriptors';

export const TRANSCRIPT_READY_REASON = 'TRANSCRIPT_READY';
export const SUMMARY_TRIGGER_MANUAL_PENDING_REASON = 'SUMMARY_TRIGGER_MANUAL' as const;
export const REFINALIZE_MANUAL_TRIGGER_REASON = 'manual-trigger';
export const CONSULTATION_NOT_STOPPED = 'CONSULTATION_NOT_STOPPED';
export const MANUAL_REQUEST_TRIGGER = 'MANUAL_REQUEST';
/** 409 — a manual-mode note requested on a STOPPED consultation that holds no input for its current encounter. */
export const CONSULTATION_NO_ENCOUNTER_INPUT = 'CONSULTATION_NO_ENCOUNTER_INPUT';

/** The capture states in which a manual-mode note request is refused (OD-4). */
export const SUMMARY_REQUEST_LIVE_CAPTURE_STATUSES: ReadonlySet<string> = new Set(['OPEN', 'RECORDING', 'PAUSED']);

/** `Consultation.metadata` keys this feature owns. */
export const SUMMARY_TRIGGER_METADATA_KEY = 'summaryTrigger';
export const SUMMARY_RELEASE_METADATA_KEY = 'summaryRelease';
export const SUMMARY_REQUEST_METADATA_KEY = 'summaryRequest';
/** The note row's (`RAW_SUMMARY` ContextItem) metadata key naming why it was generated (AC-11). */
export const GENERATION_TRIGGER_METADATA_KEY = 'generationTrigger';

/** A release outlives the longest handoff wait (`LIVE_HANDOFF_MAX_WAIT_SECONDS = 7200`). */
export const SUMMARY_RELEASE_TTL_SECONDS = 7_200;

export type SummaryTriggerSource = 'department' | 'tenant' | 'system' | 'code-default';

export interface ResolvedSummaryTrigger {
  mode: ConsultationSummaryTriggerMode;
  source: SummaryTriggerSource;
}

/** `metadata.summaryTrigger`, written once when the consultation is created. */
export interface SummaryTriggerStamp extends ResolvedSummaryTrigger {
  resolvedAt: string;
}

/** A clinician's request releasing a held governed run for ONE transcript state (and run). */
export interface SummaryRelease {
  trigger: typeof MANUAL_REQUEST_TRIGGER;
  stateKey: string;
  runId?: string;
  releasedAt: string;
}

/** What the effective mode is read from: the stamp, else the live cascade. */
export interface SummaryTriggerSubject {
  tenantId: string;
  departmentId?: string | null;
  metadata?: unknown;
}

const SOURCES: ReadonlySet<string> = new Set(['department', 'tenant', 'system', 'code-default']);

export function summaryReleaseKey(consultationId: string): string {
  return `consultation:summary-release:${consultationId}`;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The stamp, or `null` for a row opened before TASK-1101 (or a malformed one). */
export function readSummaryTriggerStamp(metadata: unknown): ResolvedSummaryTrigger | null {
  const stamp = objectOf(objectOf(metadata)?.[SUMMARY_TRIGGER_METADATA_KEY]);
  if (!stamp || !isConsultationSummaryTriggerMode(stamp.mode)) return null;
  const source = typeof stamp.source === 'string' && SOURCES.has(stamp.source) ? (stamp.source as SummaryTriggerSource) : 'code-default';
  return { mode: stamp.mode, source };
}

export function withSummaryTriggerStamp(metadata: unknown, stamp: SummaryTriggerStamp): Record<string, unknown> {
  return { ...(objectOf(metadata) ?? {}), [SUMMARY_TRIGGER_METADATA_KEY]: { ...stamp } };
}

/** The Department column's spelling of the registry vocabulary; `null` / absent = no opinion. */
export function departmentSummaryTrigger(value: SummaryTriggerMode | string | null | undefined): ConsultationSummaryTriggerMode | null {
  if (value === 'MANUAL') return 'manual';
  if (value === 'AUTO_ON_STOP') return 'auto_on_stop';
  return null;
}

export function readSummaryRelease(value: unknown): SummaryRelease | null {
  const release = objectOf(value);
  if (!release || typeof release.stateKey !== 'string' || release.stateKey.length === 0) return null;
  return {
    trigger: MANUAL_REQUEST_TRIGGER,
    stateKey: release.stateKey,
    ...(typeof release.runId === 'string' && release.runId ? { runId: release.runId } : {}),
    releasedAt: typeof release.releasedAt === 'string' ? release.releasedAt : '',
  };
}

/**
 * A release opens the hold for exactly the transcript state it names; when it names a run, only
 * that run. A newer transcript state (a late final, a later encounter) stays held (R-2).
 */
export function releaseMatches(release: SummaryRelease | null, target: { stateKey: string; runId?: string }): boolean {
  if (!release || release.stateKey !== target.stateKey) return false;
  return !release.runId || !target.runId || release.runId === target.runId;
}

/**
 * AC-11 — the generation trigger a note delivery records on its row: `MANUAL_REQUEST` when the
 * consultation holds a manual request record and the delivery answers it (a jobId-less governed
 * delivery, or the harness-doc run carrying the request's job id); otherwise `null`.
 */
export function manualRequestTriggerFor(metadata: unknown, deliveryJobId: string | null | undefined): typeof MANUAL_REQUEST_TRIGGER | null {
  const request = objectOf(objectOf(metadata)?.[SUMMARY_REQUEST_METADATA_KEY]);
  if (!request || request.trigger !== MANUAL_REQUEST_TRIGGER) return null;
  if (deliveryJobId && typeof request.jobId === 'string' && request.jobId !== deliveryJobId) return null;
  return MANUAL_REQUEST_TRIGGER;
}

/** The note row's metadata with the trigger set — or REMOVED, so a re-draft never inherits a stale one. */
export function withGenerationTrigger(metaData: unknown, trigger: string | null): Record<string, unknown> {
  const { [GENERATION_TRIGGER_METADATA_KEY]: _previous, ...rest } = objectOf(metaData) ?? {};
  return trigger ? { ...rest, [GENERATION_TRIGGER_METADATA_KEY]: trigger } : rest;
}

export const ISummaryTriggerService = Symbol('ISummaryTriggerService');

/**
 * Resolution, the OD-4 refusal and the release store. Every consumer injects it optional + trailing;
 * an UNWIRED consumer keeps its pre-TASK-1101 (auto_on_stop) behaviour, and the module-wiring test
 * (`summary-trigger.wiring.task1101.test.ts`) pins that every production module wires it.
 */
export interface ISummaryTriggerService {
  /** Department → tenant → SYSTEM → code default. A department read failure propagates. */
  resolve(input: { tenantId: string; departmentId?: string | null }): Promise<ResolvedSummaryTrigger>;
  /** The consultation's stamp; a row with none resolves live (read-only). */
  effectiveFor(consultation: SummaryTriggerSubject): Promise<ResolvedSummaryTrigger>;
  isManual(consultation: SummaryTriggerSubject): Promise<boolean>;
  /**
   * OD-4 — 409 `CONSULTATION_NOT_STOPPED` in manual mode while capture is live. TASK-1127 — and 409
   * `CONSULTATION_NO_ENCOUNTER_INPUT` in manual mode on a STOPPED consultation with nothing for its
   * current encounter; that check needs `id` (and `currentEncounterSeq` to scope it), else it is skipped, and it is skipped
   * while `processing` is FINALIZING_TRANSCRIPT (the stop final is not persisted yet). BUG-009 — in
   * either mode, 409 `CONSULTATION_APPROVED` / `CONSULTATION_CLOSED` on a locked consultation.
   */
  assertRequestable(
    consultation: SummaryTriggerSubject & { status: unknown; id?: string; currentEncounterSeq?: number | null; processing?: unknown },
  ): Promise<void>;
  /** Release a held governed run for `stateKey` (and `runId` when known). */
  release(consultationId: string, input: { stateKey: string; runId?: string }): Promise<void>;
  isReleased(consultation: { id: string; metadata?: unknown }, input: { stateKey: string; runId?: string }): Promise<boolean>;
  /** AC-11 — record that a note was requested explicitly in manual mode (`metadata.summaryRequest`). */
  recordManualRequest(consultationId: string, input: { jobId?: string }): Promise<void>;
}
