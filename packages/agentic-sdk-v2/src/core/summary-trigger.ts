/**
 * TASK-1101 — manual summary trigger helpers.
 */

import { AgenticError } from '../types/common';

/**
 * Whether `error` is the 409 `CONSULTATION_NOT_STOPPED` a manual-mode summary request answers while
 * capture is still live (OPEN, RECORDING, PAUSED). Stop the consultation, then request the summary.
 */
export function isConsultationNotStoppedError(error: unknown): boolean {
  if (!(error instanceof AgenticError)) return false;
  const code = (error.context as Record<string, unknown> | undefined)?.code;
  return code === 'CONSULTATION_NOT_STOPPED' || (error.code as string) === 'CONSULTATION_NOT_STOPPED';
}
