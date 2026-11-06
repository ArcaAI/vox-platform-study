import type { CaptureState, ConsultationCaptureView, ConsultationProcessing, GuardrailHoldResolution, StopResult } from '@arcaai/types';
import type { CapturePrincipal } from '../capture-lock/consultation-capture-lock.interface';
import type { ConsultationResponse } from '../consultation/dto/consultation.response';

/** Who is acting, as resolved by the controller (human JWT, API key, or service account). */
export interface ClinicalCaller {
  userId?: string;
  serviceAccountId?: string;
  apiKeyId?: string;
  isMachine: boolean;
}

/**
 * TASK-1100 — the capture group a `start` binds, as the gateway's session bindings declare it. The
 * gateway reads it (tenant-scoped, after its 404 ownership checks); the lifecycle owns the rules.
 */
export interface StartCaptureGroup {
  captureGroupId: string;
  /** Every ACTIVE member session of the group on this consultation (the started ones among them), with its mic. */
  members: ReadonlyArray<{ sessionId: string; micId: string }>;
}

/** What `start` is told about the capture it is starting. */
export interface StartCaptureOptions {
  /** One STT streaming session (the single-id form). */
  sttSessionId?: string;
  /**
   * TASK-1100 (AC-2) — the member sessions of ONE capture group, bound together. Mutually exclusive
   * with `sttSessionId` (400 `START_SESSION_TARGET_CONFLICT`).
   */
  sttSessionIds?: string[];
  /**
   * TASK-1100 — the group the started session(s) belong to. Required with `sttSessionIds` (absent ⇒
   * 400 `CAPTURE_GROUP_INVALID`); with `sttSessionId` it only makes the supersede group-aware.
   */
  captureGroup?: StartCaptureGroup;
  /**
   * Supersede, by the DURABLE binding, older live STT sessions of this consultation. Group-aware:
   * a sibling of the started group is never superseded.
   */
  supersedeByDurableBinding?: boolean;
  /**
   * TASK-1105 (OD-5) — take the exclusive capture over from a different live holder. Only read
   * while the tenant's `consultation.capture.exclusive` is on. The caller has already passed
   * `verifyConsultationOwnership`.
   */
  takeover?: boolean;
  /**
   * TASK-1105 (OD-4, AC-11) — the CREDENTIAL principal starting the capture (the controller's
   * `ClinicalCaller` class + principal id). Absent ⇒ read from the request (service account, then
   * API key, then the human JWT).
   */
  capturePrincipal?: CapturePrincipal;
}

/** Why the sweep stopped a consultation; recorded as the transition reason (BUG-103). */
export type ConsultationAutoStopReason = 'auto_stop_stale' | 'auto_stop_max_duration';

/**
 * The consultation lifecycle commands. Every method resolves the consultation inside the
 * caller's tenant (404 otherwise) and refuses an illegal transition with
 * 409 `CONSULTATION_TRANSITION_ILLEGAL`.
 */
export abstract class IConsultationLifecycleService {
  /**
   * A group start (`sttSessionIds`) answers `CaptureState` with the `CaptureGroupStartEcho` fields (`sessionIds`, `captureGroupId`).
   *
   * TASK-1105 — two opt-in refusals, both before anything is written: 409 `CONSULTATION_STOP_FINAL`
   * (`consultation.capture.stopIsFinal`, STOPPED with no staged encounter) and 409
   * `CONSULTATION_CAPTURE_HELD` (`consultation.capture.exclusive`, another live holder, no `takeover`).
   */
  abstract start(consultationId: string, options?: StartCaptureOptions): Promise<CaptureState>;
  /**
   * `guardrail_hold`: capture stopped by a guardrail block (TASK-1050 §9.7.5) — recorded as the transition reason,
   * and (TASK-1072) on the row, so the hold's release resumes the capture it stopped; `noticeId` rides on the
   * `paused` frame as the hold's pointer (the ONE frame a hold entry on a RECORDING consultation emits).
   */
  abstract pause(
    consultationId: string,
    options?: { reason?: 'user' | 'stale_recording' | 'guardrail_hold'; noticeId?: string },
  ): Promise<CaptureState>;
  /**
   * TASK-1105 (AC-9) — the capture lease as the reader sees it, for `GET consultations/:id`
   * `capture`. `undefined` while exclusive capture is off (the field is then absent), or when the
   * lease cannot be read. 404 for another tenant's consultation.
   */
  abstract captureView(consultationId: string, options?: { capturePrincipal?: CapturePrincipal }): Promise<ConsultationCaptureView | undefined>;
  /** Idempotent on STOPPED: returns the current `finalTranscript` state. */
  abstract stop(consultationId: string, options?: { waitForFinal?: boolean; autoReason?: ConsultationAutoStopReason }): Promise<StopResult>;
  /**
   * Approve the whole consultation (snapshot of every item's current version; locks content).
   * On CLOSED_INCOMPLETE (a late sign-off) it reopens, approves and closes atomically.
   * On CLOSED_COMPLETE it is an idempotent no-op.
   */
  abstract approve(
    consultationId: string,
    options: {
      expectedVersion: number;
      clinicianUserId?: string;
      overrideSafetyFlag?: boolean;
      caller: ClinicalCaller;
      legacyContextItemId?: string;
      /** TASK-1050 §9.8.3 — every open warning is acknowledged in the approve transaction either way. */
      acknowledgeGuardrailNotices?: boolean;
      /** TASK-1050 §9.8.3 / OD-24 — resolve an inbound guardrail hold and approve in one transaction. */
      resolveHold?: GuardrailHoldResolution;
    },
  ): Promise<ConsultationResponse>;
  /** CLOSED_COMPLETE when APPROVED, else CLOSED_INCOMPLETE. Idempotent on a closed row. */
  abstract close(
    consultationId: string,
    options?: { expectedVersion?: number; clinicianUserId?: string; caller?: ClinicalCaller; auto?: boolean },
  ): Promise<ConsultationResponse>;
  /**
   * CLOSED → OPEN. Attributed like `close` when a clinician is named; a service account that names
   * nobody reopens for the clinician the row names, a human for themselves.
   */
  abstract reopen(
    consultationId: string,
    options: { expectedVersion: number; reason?: string; clinicianUserId?: string; caller?: ClinicalCaller },
  ): Promise<ConsultationResponse>;
}

export const IConsultationLifecycleServiceToken = Symbol('IConsultationLifecycleService');

/**
 * Narrow gate other services use to respect the lifecycle without depending on the full
 * service. None of these methods bumps the consultation `_version`.
 */
export abstract class IConsultationLifecycleGate {
  /** 409 `CONSULTATION_APPROVED` (APPROVED / CLOSED_COMPLETE) or `CONSULTATION_CLOSED` (CLOSED_INCOMPLETE). */
  abstract assertContentWritable(consultationId: string): Promise<void>;
  abstract touchActivity(consultationId: string): Promise<void>;
  abstract beginProcessing(consultationId: string, processing: ConsultationProcessing, refId: string): Promise<void>;
  abstract endProcessing(consultationId: string, refId: string, outcome?: { failed?: boolean; reason?: string }): Promise<void>;
  abstract setProcessing(consultationId: string, processing: ConsultationProcessing, reason?: string): Promise<void>;
  abstract currentEncounterSeq(consultationId: string): Promise<number>;
}

export const IConsultationLifecycleGateToken = Symbol('IConsultationLifecycleGate');
