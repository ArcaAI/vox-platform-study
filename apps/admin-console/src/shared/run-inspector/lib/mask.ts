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

/**
 * Keys whose VALUE is run payload, from the v2 event schemas (`shared/sandbox/api/run-protocol.ts`):
 * `output.data.value`, `BoundInput.value`, `consultation.read.fields[].value`, `run.resync`
 * `snapshot.outputs` / `snapshot.result`, `run.completed.result`, `output.text.delta` /
 * `transcript.*` `text`, `output.audio.delta.chunk`, `RunError.detail`, plus the span-level
 * `outputs` / `values` / `output` / `delta` / `content` shapes. Once the walk enters one of these,
 * every leaf below it is masked whatever its key — a payload's own `label` or `message` is PHI, not
 * run structure (review PHI-3). `data.bound.inputs` is NOT listed: its `input` / `source` /
 * `phiClass` describe the binding, and its `value` is caught by `value`.
 */
const PAYLOAD_KEYS: ReadonlySet<string> = new Set(['value', 'values', 'output', 'outputs', 'result', 'text', 'delta', 'chunk', 'content', 'detail']);

/**
 * A deep copy with every non-structural leaf value replaced by the mask. `payload` treats the whole
 * value as payload (every leaf masked), for a viewer whose top-level keys are field names.
 */
export function maskPayload(value: unknown, key?: string, payload = false): unknown {
  const inPayload = payload || (key !== undefined && PAYLOAD_KEYS.has(key));
  if (!inPayload && key !== undefined && STRUCTURAL_KEYS.has(key) && (typeof value !== 'object' || value === null)) return value;
  if (Array.isArray(value)) return value.map((item) => maskPayload(item, key, inPayload));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([entryKey, entry]) => [entryKey, maskPayload(entry, entryKey, inPayload)]));
  }
  return value === undefined || value === null ? value : PHI_MASK;
}

export interface DisplayJsonOptions {
  /** The whole value is payload: mask every leaf, keep only the shape (see `maskPayload`). */
  payload?: boolean;
}

/** Pretty JSON, masked unless `reveal` — the one string the viewer shows, Copy copies and Download saves. */
export function toDisplayJson(value: unknown, reveal = false, options: DisplayJsonOptions = {}): string {
  return JSON.stringify(reveal ? value : maskPayload(value, undefined, options.payload === true), null, 2) ?? 'null';
}

/** A free-text value as a masked placeholder that still says how much there is. */
export function maskText(text: string): string {
  return `${PHI_MASK} masked (${text.length.toLocaleString('en-US')} chars)`;
}
