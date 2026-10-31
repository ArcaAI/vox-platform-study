/**
 * TASK-1109 board 50.1 — the header stepper (Capture → Transcript → Review note → Sign), derived
 * from the consultation's seven-value lifecycle status (legacy values normalised first). The list
 * row carries `status` only, not `processing`, so "note ready" is read from whether a persisted
 * draft exists — the same signal the case-note column already uses.
 */
import { normalizeScribeStatus } from '../api/types';

export type ScribeStepKey = 'capture' | 'transcript' | 'review' | 'sign';

export const SCRIBE_STEPS: ReadonlyArray<{ key: ScribeStepKey; label: string }> = [
  { key: 'capture', label: 'Capture' },
  { key: 'transcript', label: 'Transcript' },
  { key: 'review', label: 'Review note' },
  { key: 'sign', label: 'Sign' },
];

export interface ScribeStepState {
  current: ScribeStepKey;
  /** True once the visit is signed or closed: every step, the last included, is done. */
  complete: boolean;
}

export function deriveScribeStep(status: string | null | undefined, hasNote: boolean): ScribeStepState | null {
  const normalized = normalizeScribeStatus(status)?.status;
  if (!normalized) return null;
  switch (normalized) {
    case 'APPROVED':
    case 'CLOSED_COMPLETE':
    case 'CLOSED_INCOMPLETE':
      return { current: 'sign', complete: true };
    case 'STOPPED':
      return { current: hasNote ? 'review' : 'transcript', complete: false };
    default:
      return { current: 'capture', complete: false };
  }
}
