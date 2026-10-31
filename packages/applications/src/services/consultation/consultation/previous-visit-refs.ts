/**
 * BUG-069 — the other previous visits a revisit named. Its own module (not `open-markers.ts`): the
 * gateway reads the key at module scope, and several suites mock `open-markers` wholesale.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * BUG-069 (OD-1, 2026-10-31) — the previous visits a revisit named BESIDE its parent, newest first.
 * The parent stays the one `parentConsultationId` (the newest selected); these are context references
 * the pre-summary reads. Server-owned: written at open after every id passed the parent's own guards,
 * and dropped from caller metadata.
 */
export const CONSULTATION_PREVIOUS_VISIT_REFS_MARKER = 'previousVisitRefs';

export function withPreviousVisitRefs(metadata: unknown, refs: readonly string[]): Record<string, unknown> {
  return {
    ...(isPlainObject(metadata) ? metadata : {}),
    [CONSULTATION_PREVIOUS_VISIT_REFS_MARKER]: [...refs],
  };
}

/** The recorded previous-visit references; anything that is not a list of non-empty strings reads as none. */
export function readPreviousVisitRefs(metadata: unknown): string[] {
  if (!isPlainObject(metadata)) return [];
  const value = metadata[CONSULTATION_PREVIOUS_VISIT_REFS_MARKER];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : [];
}
