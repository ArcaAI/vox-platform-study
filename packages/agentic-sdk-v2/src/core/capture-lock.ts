/**
 * TASK-1105 — exclusive capture lock / stop is final helpers.
 */

import { CAPTURE_TAKEN_OVER_CLOSE_CODE, CAPTURE_TAKEN_OVER_CLOSE_REASON } from '@arcaai/types';
import type { CaptureHeldHolder } from '@arcaai/types';
import { AgenticError } from '../types/common';

function codeOf(error: unknown): string | undefined {
  if (!(error instanceof AgenticError)) return undefined;
  const fromContext = (error.context as Record<string, unknown> | undefined)?.code;
  return typeof fromContext === 'string' ? fromContext : (error.code as string);
}

/** The 409 `CONSULTATION_CAPTURE_HELD` a `start` answers while another live holder has the capture. Retry with `takeover: true` to take it over. */
export function isCaptureHeldError(error: unknown): boolean {
  return codeOf(error) === 'CONSULTATION_CAPTURE_HELD';
}

/** The 409 `CONSULTATION_STOP_FINAL` a `start` answers on a stopped consultation when the tenant made stop final. */
export function isStopFinalError(error: unknown): boolean {
  return codeOf(error) === 'CONSULTATION_STOP_FINAL';
}

/** The holder description a `CONSULTATION_CAPTURE_HELD` error carries in `context.holder`, when the transport kept it. */
export function captureHolderOf(error: unknown): CaptureHeldHolder | undefined {
  if (!isCaptureHeldError(error)) return undefined;
  const holder = (error as AgenticError).context?.holder;
  return holder && typeof holder === 'object' ? (holder as CaptureHeldHolder) : undefined;
}

/** Whether an STT socket close is the takeover close (4409 `CAPTURE_TAKEN_OVER`) rather than any other supersede or failure. */
export function isCaptureTakenOverClose(code: number, reason: string | undefined): boolean {
  return code === CAPTURE_TAKEN_OVER_CLOSE_CODE && reason === CAPTURE_TAKEN_OVER_CLOSE_REASON;
}
