/**
 * Renders a `LogEntry` as ONE contract line (TASK-1180).
 *
 * The contract is `docs/operations/observability/log-line-contract.md`; its
 * machine half is `tests/contracts/log-line.fixture.json`. Three properties
 * this module guarantees, because each one has lost lines in production:
 *
 *  - **Every line is valid.** Required keys always present, `error` always an
 *    object with a `type`, forbidden keys never top-level.
 *  - **No line is lost.** Circular references, BigInt, functions and throwing
 *    getters render as placeholders; `JSON.stringify` never sees them (TS-10).
 *  - **No line exceeds `MAX_LINE_BYTES`.** Long strings and the stack are cut
 *    first, then `truncated: true` is set (CP-4).
 */
import type { LogEntry } from './types';

/** `tests/contracts/log-line.fixture.json#maxLineBytes`. */
export const MAX_LINE_BYTES = 16_384;

/** First pass of the cap: every string longer than this is cut. */
const MAX_STRING_CHARS = 1_024;
/** The stack gets more room than a plain string: it is the one field an operator reads in full. */
const MAX_STACK_CHARS = 4_096;
/** Second pass, for a line still over the cap after the first. */
const TIGHT_STRING_CHARS = 256;
const TIGHT_STACK_CHARS = 1_024;
const TRUNCATION_MARK = '…[truncated]';

/** How deep a meta value is rendered; deeper becomes `'[Depth]'`. */
const MAX_DEPTH = 8;
/** How deep an `error.cause` chain is rendered (matches the redactor's walk). */
const MAX_CAUSE_DEPTH = 5;

/**
 * Keys a line must never carry at the top level (`forbiddenKeys` in the fixture).
 * CONTENT keys are dropped: their value is clinical text or a credential.
 * LEGACY keys are kept under `payload_<key>`, the same rule a payload key that
 * collides with the line's own identity follows.
 */
const CONTENT_KEYS = new Set(['body', 'transcript', 'prompt', 'completion', 'text', 'content', 'utterance', 'password', 'authorization', 'cookie']);
const LEGACY_KEYS = new Set(['event', 'context', 'request_id', 'tenant_id', 'timestampMs', 'msg', 'severity']);

/** The keys the line itself owns; a payload key with one of these names is renamed. */
const LINE_KEYS = new Set([
  'timestamp',
  'level',
  'message',
  'service',
  'version',
  'env',
  'logger',
  'traceId',
  'spanId',
  'requestId',
  'tenantId',
  'userId',
  'agentSlug',
  'credentialClass',
  'error',
  'truncated',
]);

/** Fields kept when even the tight pass is over the cap. */
const ESSENTIAL_KEYS = [...LINE_KEYS];

type Rec = Record<string, unknown>;

/**
 * Render an error-ish value as the contract's `{ type, message, stack?, code? }`
 * (+ `status` and a nested `cause` of the same shape).
 *
 * Anything the call site passed as `error` lands here: an `Error`, a plain
 * object, or — at most of the ~700 `error: err.message` sites — a bare string.
 * A bare string used to render as `"error":"boom"`, which the contract rejects.
 */
export function formatError(error: unknown, depth = 0): Rec | undefined {
  if (error === undefined || error === null) return undefined;

  if (error instanceof Error) {
    const { code, status, statusCode, cause } = error as Error & { code?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown };
    const resolvedStatus = status ?? statusCode;
    const out: Rec = {
      type: typeNameOf(error),
      message: error.message,
    };
    if (error.stack) out.stack = error.stack;
    if (code !== undefined && code !== null) out.code = toScalar(code);
    if (resolvedStatus !== undefined && resolvedStatus !== null) out.status = toScalar(resolvedStatus);
    if (cause !== undefined && cause !== null && depth < MAX_CAUSE_DEPTH) out.cause = formatError(cause, depth + 1);
    return out;
  }

  if (typeof error === 'object') {
    const obj = error as Rec;
    const type = typeof obj.type === 'string' ? obj.type : typeof obj.name === 'string' ? obj.name : 'Error';
    const message = typeof obj.message === 'string' ? obj.message : safeString(obj);
    const out: Rec = { type, message };
    if (typeof obj.stack === 'string') out.stack = obj.stack;
    if (obj.code !== undefined && obj.code !== null) out.code = toScalar(obj.code);
    return out;
  }

  return { type: 'Error', message: String(error) };
}

function typeNameOf(error: Error): string {
  if (error.name && error.name !== 'Error') return error.name;
  const ctor = error.constructor?.name;
  return ctor && ctor !== 'Object' ? ctor : 'Error';
}

function toScalar(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return safeString(value);
}

function safeString(value: unknown): string {
  try {
    const json = JSON.stringify(toJsonSafe(value));
    return json === undefined ? String(value) : json;
  } catch {
    return '[Unserializable]';
  }
}

/**
 * A JSON-safe copy of `value`: circular → `'[Circular]'`, BigInt → string,
 * functions/symbols dropped, `Error` → `formatError`, binary → length marker,
 * depth-bounded. Only ANCESTORS count as circular, so a shared (non-cyclic)
 * reference renders in full each time.
 */
export function toJsonSafe(value: unknown, depth = 0, ancestors: object[] = []): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : String(value);
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return undefined;
  }

  const obj = value as object;
  if (ancestors.includes(obj)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Depth]';
  if (obj instanceof Error) return formatError(obj);
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString();
  if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return `[Binary ${(obj as ArrayBuffer).byteLength} bytes]`;

  const nextAncestors = [...ancestors, obj];
  if (Array.isArray(obj)) {
    return obj.map((item) => {
      const safe = toJsonSafe(item, depth + 1, nextAncestors);
      return safe === undefined ? null : safe;
    });
  }
  if (obj instanceof Map) return toJsonSafe(Object.fromEntries(obj), depth, ancestors);
  if (obj instanceof Set) return toJsonSafe([...obj], depth, ancestors);

  const out: Rec = {};
  let keys: string[];
  try {
    keys = Object.keys(obj);
  } catch {
    return '[Unserializable]';
  }
  for (const key of keys) {
    let item: unknown;
    try {
      item = (obj as Rec)[key];
    } catch {
      item = '[Unserializable]';
    }
    const safe = toJsonSafe(item, depth + 1, nextAncestors);
    if (safe !== undefined) out[key] = safe;
  }
  return out;
}

/** The structured record for one entry, before size capping. */
export function toRecord(entry: LogEntry): Rec {
  const rec: Rec = {
    timestamp: entry.timestamp,
    level: entry.level,
    message: entry.message.length > 0 ? entry.message : '(empty message)',
    service: entry.serviceName,
    version: entry.serviceVersion,
    env: entry.environment,
    logger: entry.logger,
  };
  if (entry.traceId) rec.traceId = entry.traceId;
  if (entry.spanId) rec.spanId = entry.spanId;
  if (entry.requestId) rec.requestId = entry.requestId;
  if (entry.tenantId) rec.tenantId = entry.tenantId;
  if (entry.userId) rec.userId = entry.userId;
  if (entry.agentSlug) rec.agentSlug = entry.agentSlug;
  if (entry.credentialClass) rec.credentialClass = entry.credentialClass;
  const error = formatError(entry.error);
  if (error) rec.error = toJsonSafe(error);

  if (entry.meta) {
    for (const [key, value] of Object.entries(entry.meta)) {
      if (value === undefined || CONTENT_KEYS.has(key)) continue;
      // The line's own identity WINS over a payload field of the same name: a
      // caller cannot rewrite who emitted a line, its level, or its trace. The
      // payload's value is kept under `payload_<key>` rather than dropped.
      const target = LINE_KEYS.has(key) || LEGACY_KEYS.has(key) ? `payload_${key}` : key;
      const safe = toJsonSafe(value);
      if (safe !== undefined) rec[target] = safe;
    }
  }
  return rec;
}

function byteLength(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}

function cut(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}${TRUNCATION_MARK}` : value;
}

/** Cut every string in `value` longer than `max`, depth-first. `error.stack` gets `maxStack`. */
function cutStrings(value: unknown, max: number, maxStack: number, key?: string): unknown {
  if (typeof value === 'string') return cut(value, key === 'stack' ? maxStack : max);
  if (Array.isArray(value)) return value.map((item) => cutStrings(item, max, maxStack));
  if (value !== null && typeof value === 'object') {
    const out: Rec = {};
    for (const [k, v] of Object.entries(value as Rec)) out[k] = cutStrings(v, max, maxStack, k);
    return out;
  }
  return value;
}

/**
 * Render one entry as one line (no trailing newline), at most `MAX_LINE_BYTES`.
 * Never throws: a renderer bug degrades to a minimal valid line.
 */
export function renderLine(entry: LogEntry): string {
  let rec: Rec;
  try {
    rec = toRecord(entry);
    const line = JSON.stringify(rec);
    if (byteLength(line) <= MAX_LINE_BYTES) return line;
  } catch {
    return JSON.stringify(minimalRecord(entry, { renderFailed: true }));
  }

  // Pass 1: long strings and the stack.
  let capped = cutStrings(rec, MAX_STRING_CHARS, MAX_STACK_CHARS) as Rec;
  capped.truncated = true;
  let line = JSON.stringify(capped);
  if (byteLength(line) <= MAX_LINE_BYTES) return line;

  // Pass 2: tighter, still every field.
  capped = cutStrings(rec, TIGHT_STRING_CHARS, TIGHT_STACK_CHARS) as Rec;
  capped.truncated = true;
  line = JSON.stringify(capped);
  if (byteLength(line) <= MAX_LINE_BYTES) return line;

  // Pass 3: the line's own keys only, and the names of what was dropped.
  const essential: Rec = {};
  for (const key of ESSENTIAL_KEYS) if (key in capped) essential[key] = capped[key];
  essential.truncated = true;
  essential.droppedFields = Object.keys(capped)
    .filter((k) => !(k in essential))
    .slice(0, 50);
  line = JSON.stringify(essential);
  if (byteLength(line) <= MAX_LINE_BYTES) return line;

  return JSON.stringify(minimalRecord(entry, { truncated: true }));
}

function minimalRecord(entry: LogEntry, extra: Rec): Rec {
  return {
    timestamp: entry.timestamp,
    level: entry.level,
    message: cut(String(entry.message || '(empty message)'), TIGHT_STRING_CHARS),
    service: entry.serviceName,
    version: entry.serviceVersion,
    env: entry.environment,
    logger: cut(String(entry.logger), TIGHT_STRING_CHARS),
    ...extra,
  };
}
