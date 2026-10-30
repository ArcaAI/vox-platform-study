import { isPersonalizationErrorCode, type PersonalizationErrorCode } from '@arcaai/types';

import { AgenticError } from '../types';

/**
 * Whether `error` is a gateway refusal carrying a TASK-1102 personalization `code` — optionally a
 * specific one.
 *
 * `AgenticClient` puts the gateway's machine-readable code on `error.context.code`; `error.code`
 * holds the SDK status bucket (`VALIDATION_ERROR`, `FORBIDDEN`, ...), so
 * `isPersonalizationErrorCode(error.code)` is always false. This helper reads the right place. The
 * codes can also come from non-personalization routes (e.g. `CONSULTATION_APPROVED`), so a match
 * means "this code", not "this route".
 *
 * @example
 * try { await generateSummaryAsync({ documentTemplateSlug }); }
 * catch (e) { if (isPersonalizationError(e, 'TEMPLATE_NOT_SELECTABLE')) pickAgain(); else throw e; }
 */
export function isPersonalizationError(error: unknown, code?: PersonalizationErrorCode): error is AgenticError {
  if (!(error instanceof AgenticError)) return false;
  const serverCode = error.context?.code;
  if (typeof serverCode !== 'string' || !isPersonalizationErrorCode(serverCode)) return false;
  return code === undefined || serverCode === code;
}
