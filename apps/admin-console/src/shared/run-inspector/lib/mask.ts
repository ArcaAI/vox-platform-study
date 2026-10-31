/**
 * TASK-1114 — PHI masking for what the inspector shows, copies and downloads.
 *
 * Same semantics as the Test tab's `features/workflow-studio/components/test-tab/lib/phi.ts`
 * (shared code may not import a feature, so the rule is restated here): masking replaces VALUES
 * only; keys that describe the RUN — ids, statuses, codes, timings, counts, model identity — stay
 * readable, everything else becomes the mask. The list below adds the `model.response` and
 * guardrail-check vocabulary (TASK-1114 / TASK-1050) to the Test tab's.
 */
export const PHI_MASK = '•••';

const STRUCTURAL_KEYS: ReadonlySet<string> = new Set([
  // Envelope + run / node lifecycle (Test tab list)
  'seq', 'runId', 'type', 'ts', 'nodeId', 'kind', 'slug', 'versionNumber', 'mode', 'status', 'durationMs', 'tokens', 'in', 'out',
  'degraded', 'reason', 'label', 'attempt', 'warnings', 'willRetry', 'code', 'message', 'field', 'visibility', 'format', 'sampleRate',
  'valid', 'input', 'source', 'path', 'template', 'empty', 'phiClass', 'consultationId', 'snapshot', 'utteranceIndex', 'stableChars',
  'start', 'end', 'speaker', 'language', 'name', 'chars', 'charsTotal', 'tokensTotal', 'selected', 'excluded', 'blocks', 'key',
  'truncated', 'composedPromptId', 'provider', 'model', 'fallback', 'stream', 'parameters', 'temperature', 'maxTokens', 'action',
  'detected', 'categories', 'latencyMs',
  // model.response (TASK-1114 frozen schema, media fields included)
  'connectionId', 'fundingTier', 'outcome', 'errorCode', 'finishReason', 'ttftMs', 'costEstimate', 'amount', 'currency', 'requestId',
  'ttfaMs', 'audioSeconds', 'characters', 'device', 'inferenceMs', 'modelVersion', 'lastSeq',
  // Guardrail checks (TASK-1050)
  'checks', 'checkId', 'verdict', 'actionTaken', 'category', 'score', 'confidence',
]);

/** A deep copy with every non-structural leaf value replaced by the mask. */
export function maskPayload(value: unknown, key?: string): unknown {
  if (key !== undefined && STRUCTURAL_KEYS.has(key) && (typeof value !== 'object' || value === null)) return value;
  if (Array.isArray(value)) return value.map((item) => maskPayload(item, key));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([entryKey, entry]) => [entryKey, maskPayload(entry, entryKey)]));
  }
  return value === undefined || value === null ? value : PHI_MASK;
}

/** Pretty JSON, masked unless `reveal` — the one string the viewer shows, Copy copies and Download saves. */
export function toDisplayJson(value: unknown, reveal = false): string {
  return JSON.stringify(reveal ? value : maskPayload(value), null, 2) ?? 'null';
}

/** A free-text value as a masked placeholder that still says how much there is. */
export function maskText(text: string): string {
  return `${PHI_MASK} masked (${text.length.toLocaleString('en-US')} chars)`;
}
