import type { CaptureState, ConsultationProcessing, ConsultationStatus } from '@arcaai/types';
import { ConsultationStatus as Status, type ConsultationEntity } from '@arcaai/domains';

/** The capture view of a consultation row, as `start` / `pause` / `stop` answer it. */
export function toCaptureState(entity: ConsultationEntity, sessionId?: string): CaptureState {
  return {
    consultationId: entity.id,
    status: entity.status as ConsultationStatus,
    processing: entity.processing as ConsultationProcessing,
    encounterSeq: entity.currentEncounterSeq,
    ...(sessionId ? { sessionId } : {}),
    recording: entity.status === Status.RECORDING,
    paused: entity.status === Status.PAUSED,
    version: entity.version,
    updatedAt: (entity.updatedAt ?? new Date()).toISOString(),
  };
}

/**
 * TASK-1105 (AC-9) — `state` with `captureHeld` while exclusive capture is on; `undefined` (off)
 * returns it unchanged, so the pre-TASK-1105 shape is kept byte for byte.
 */
export function withCaptureHeld<T extends CaptureState>(state: T, captureHeld: boolean | undefined): T {
  return captureHeld === undefined ? state : { ...state, captureHeld };
}

/**
 * TASK-1072 — the `Consultation.metadata` key a guardrail hold sets when IT paused a RECORDING
 * consultation (`pause({ reason: 'guardrail_hold' })`), so the hold's release resumes the capture it
 * stopped. Any `start` clears it; a clinician's own pause never sets it.
 */
export const GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY = 'guardrailHoldPausedCapture';

function metadataObject(metadata: unknown): Record<string, unknown> {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : {};
}

/** Whether a guardrail hold paused this consultation's capture (and nothing restarted it since). */
export function guardrailHoldPausedCapture(metadata: unknown): boolean {
  return metadataObject(metadata)[GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY] === true;
}

/** `metadata` with the marker set (`true`) or removed (`false`); every other key is kept. */
export function withGuardrailHoldPausedCapture(metadata: unknown, paused: boolean): Record<string, unknown> {
  const { [GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY]: _previous, ...rest } = metadataObject(metadata);
  return paused ? { ...rest, [GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY]: true } : rest;
}
