import { BadRequestException, ConflictException } from '@nestjs/common';
import { BusinessException } from '@arcaai/exceptions';
import { CAPTURE_GROUP_ERROR_CODES, CAPTURE_HELD_HOLDER_KEYS, CAPTURE_LOCK_ERROR_CODES, type CaptureHeldHolder } from '@arcaai/types';
import {
  ConsultationLifecycleErrorCode,
  type ConsultationEntity,
  type ConsultationStatus,
  type ConsultationTransitionOptions,
} from '@arcaai/domains';

/**
 * Every 409 the lifecycle answers, by code. The first five mirror the domain guards
 * (`ConsultationLifecycleErrorCode`); the rest are refusals the services make themselves. A client
 * branches on `code`, never on the message.
 */
export const LifecycleConflictCode = {
  TRANSITION_ILLEGAL: ConsultationLifecycleErrorCode.TRANSITION_ILLEGAL,
  PROCESSING_IN_FLIGHT: ConsultationLifecycleErrorCode.PROCESSING_IN_FLIGHT,
  REOPEN_NOT_ALLOWED: ConsultationLifecycleErrorCode.REOPEN_NOT_ALLOWED,
  ENCOUNTER_CAPTURE_ACTIVE: ConsultationLifecycleErrorCode.ENCOUNTER_CAPTURE_ACTIVE,
  CONSULTATION_APPROVED: ConsultationLifecycleErrorCode.CONSULTATION_APPROVED,
  /** Content edit on a CLOSED_INCOMPLETE consultation (reopen it first). */
  CONSULTATION_CLOSED: 'CONSULTATION_CLOSED',
  /** `start` on a consultation that can no longer be recorded (APPROVED / closed). */
  CONSULTATION_NOT_RECORDABLE: 'CONSULTATION_NOT_RECORDABLE',
  /** `start` naming an STT session apps/stt reports as not active. */
  STT_SESSION_NOT_ACTIVE: 'STT_SESSION_NOT_ACTIVE',
  /** TASK-1050 — `start` on a consultation in a guardrail hold: resume the hold first. */
  GUARDRAIL_HOLD: 'GUARDRAIL_HOLD',
  /**
   * TASK-1105 (AC-2, AC-6) — `start` while another live holder holds the capture lease
   * (`consultation.capture.exclusive` on). Body: `{ code, message, holder }`, see {@link captureHeldConflict}.
   */
  CONSULTATION_CAPTURE_HELD: CAPTURE_LOCK_ERROR_CODES.CONSULTATION_CAPTURE_HELD,
  /**
   * TASK-1105 (AC-13) — `start` on a STOPPED consultation with no staged next encounter
   * (`consultation.capture.stopIsFinal` on). Body: `{ code, message, status: 'STOPPED' }`, see {@link stopFinalConflict}.
   */
  CONSULTATION_STOP_FINAL: CAPTURE_LOCK_ERROR_CODES.CONSULTATION_STOP_FINAL,
} as const;
export type LifecycleConflictCode = (typeof LifecycleConflictCode)[keyof typeof LifecycleConflictCode];

export function lifecycleConflict(code: LifecycleConflictCode, message: string, details: Record<string, unknown> = {}): ConflictException {
  return new ConflictException({ code, message, ...details });
}

/**
 * The content lock, for a caller that already holds the status: approved / approved-and-closed ⇒ 409
 * `CONSULTATION_APPROVED`, closed incomplete ⇒ 409 `CONSULTATION_CLOSED`. A reopened consultation is
 * writable again.
 */
export function assertStatusContentWritable(status: unknown): void {
  if (status === 'APPROVED' || status === 'CLOSED_COMPLETE') {
    throw lifecycleConflict(LifecycleConflictCode.CONSULTATION_APPROVED, 'The consultation is approved; its content is locked.', { status });
  }
  if (status === 'CLOSED_INCOMPLETE') {
    throw lifecycleConflict(LifecycleConflictCode.CONSULTATION_CLOSED, 'The consultation is closed; reopen it before changing its content.', { status });
  }
}

/** `stop` on a consultation that is still OPEN: the 409 stays `CONSULTATION_TRANSITION_ILLEGAL`, with the way forward. */
export const STOP_BEFORE_START_MESSAGE =
  'Capture was never started on this consultation, so it cannot be stopped. Start it first (POST :id/start; no audio session is needed for a text-only note), then stop it.';

export const CAPTURE_HELD_MESSAGE = 'Capture is held by another live session. Retry with takeover: true to take it over.';

export const STOP_FINAL_MESSAGE =
  'Capture was stopped and is final for this encounter. Open the consultation again to start a new encounter, or reopen it.';

/**
 * TASK-1105 — the 409 `CONSULTATION_CAPTURE_HELD`. The holder is rebuilt from
 * `CAPTURE_HELD_HOLDER_KEYS` (AC-3): whatever record is handed in, no session id, group id or
 * principal id reaches the wire.
 */
export function captureHeldConflict(holder: CaptureHeldHolder): ConflictException {
  const allowed = Object.fromEntries(CAPTURE_HELD_HOLDER_KEYS.map((key) => [key, holder[key]])) as unknown as CaptureHeldHolder;
  return lifecycleConflict(LifecycleConflictCode.CONSULTATION_CAPTURE_HELD, CAPTURE_HELD_MESSAGE, { holder: allowed });
}

/** TASK-1105 — the 409 `CONSULTATION_STOP_FINAL`; `open` (next encounter) and `reopen` stay the way back. */
export function stopFinalConflict(): ConflictException {
  return lifecycleConflict(LifecycleConflictCode.CONSULTATION_STOP_FINAL, STOP_FINAL_MESSAGE, { status: 'STOPPED' });
}

/**
 * TASK-1100 — every 400 a capture-group `start` answers, by code (AC-2). They run AFTER the
 * existence and ownership checks (a foreign session id is 404, never one of these) and after the
 * liveness check (409 `STT_SESSION_NOT_ACTIVE`):
 *
 * - `START_SESSION_TARGET_CONFLICT` — the body names both `sessionId` and `sessionIds`.
 * - `CAPTURE_GROUP_INVALID` — the named sessions do not share one `captureGroupId`, or two of them
 *   carry the same `micId`.
 * - `CAPTURE_GROUP_TOO_LARGE` — more sessions than the tenant's `stt.captureGroup.maxMicrophones`.
 */
export const LifecycleBadRequestCode = {
  START_SESSION_TARGET_CONFLICT: CAPTURE_GROUP_ERROR_CODES.START_SESSION_TARGET_CONFLICT,
  CAPTURE_GROUP_INVALID: CAPTURE_GROUP_ERROR_CODES.CAPTURE_GROUP_INVALID,
  CAPTURE_GROUP_TOO_LARGE: CAPTURE_GROUP_ERROR_CODES.CAPTURE_GROUP_TOO_LARGE,
} as const;
export type LifecycleBadRequestCode = (typeof LifecycleBadRequestCode)[keyof typeof LifecycleBadRequestCode];

export function lifecycleBadRequest(code: LifecycleBadRequestCode, message: string, details: Record<string, unknown> = {}): BadRequestException {
  return new BadRequestException({ code, message, ...details });
}

/**
 * Translate a domain lifecycle refusal into its coded 409. Anything else is rethrown untouched.
 */
export function toLifecycleConflict(error: unknown): unknown {
  if (!(error instanceof BusinessException)) return error;
  const metadata = (error.metadata ?? {}) as Record<string, unknown>;
  const code = typeof metadata.code === 'string' ? metadata.code : LifecycleConflictCode.TRANSITION_ILLEGAL;
  const { code: _code, ...details } = metadata;
  return new ConflictException({ code, message: error.message, ...details });
}

/** `entity.transitionTo` with the refusal mapped to its coded 409. */
export function applyLifecycleTransition(
  entity: ConsultationEntity,
  next: ConsultationStatus,
  actor: string,
  reason: string,
  options: ConsultationTransitionOptions = {},
): boolean {
  try {
    return entity.transitionTo(next, actor, reason, options);
  } catch (error) {
    throw toLifecycleConflict(error);
  }
}
