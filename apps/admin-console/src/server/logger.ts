/**
 * Admin-console server logger (TASK-1180 FE-1/FE-2/FE-9).
 *
 * One JSON object per line on stdout, shaped by the HOPE log-line contract
 * (`docs/operations/observability/log-line-contract.md`). No transport, no dependency: the node
 * agent tails stdout. Server-side only; it must never be imported by a client component.
 * (It deliberately does not `import 'server-only'`, because `instrumentation.ts` is bundled for
 * more than one runtime and uses it behind its own `NEXT_RUNTIME === 'nodejs'` guard.)
 *
 * Default to silence: info is for lifecycle and state changes, warn/error for failures. Never log
 * request or response bodies, tokens, cookies or error messages that can echo user input.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';

const SERVICE = 'hope-admin-console';
const MAX_LINE_BYTES = 16_384;
const MAX_STRING = 1_024;
const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Keys the contract forbids on a line (content and legacy spellings). */
const FORBIDDEN_KEYS = new Set([
  'event',
  'context',
  'request_id',
  'tenant_id',
  'timestampMs',
  'msg',
  'severity',
  'body',
  'transcript',
  'prompt',
  'completion',
  'text',
  'content',
  'utterance',
  'password',
  'authorization',
  'cookie',
]);
const RESERVED_KEYS = new Set(['timestamp', 'level', 'message', 'service', 'version', 'env', 'logger']);

export interface LogFields {
  requestId?: string;
  tenantId?: string;
  userId?: string;
  error?: { type: string; code?: string; message?: string };
  [key: string]: unknown;
}

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

type Sink = (line: string) => void;

const stdoutSink: Sink = (line) => {
  if (typeof process !== 'undefined' && process.stdout?.write) process.stdout.write(`${line}\n`);
};
let sink: Sink = stdoutSink;

/** Test seam: capture lines. `null` restores stdout. */
export function setLogSink(next: Sink | null): void {
  sink = next ?? stdoutSink;
}

let cachedVersion: string | undefined;

/** `version` of the baked build-info contract, else `unknown`. Read once, never throws. */
function resolveVersion(): string {
  if (cachedVersion) return cachedVersion;
  let version = 'unknown';
  try {
    const fs = (process as { getBuiltinModule?: (id: string) => typeof import('node:fs') }).getBuiltinModule?.('node:fs');
    const parsed: unknown = fs ? JSON.parse(fs.readFileSync('/app/build-info.json', 'utf8')) : undefined;
    const candidate = (parsed as { version?: unknown } | undefined)?.version;
    if (typeof candidate === 'string' && candidate) version = candidate;
  } catch {
    // Absent in local dev, which is fine.
  }
  cachedVersion = version;
  return version;
}

function resolveEnv(): string {
  return process.env.DEPLOYMENT_ENVIRONMENT || process.env.NODE_ENV || 'development';
}

/** The shared `LOG_LEVEL` (contract §5), the same name every HOPE process reads; else `info`. */
function minLevel(): number {
  const wanted = process.env.LOG_LEVEL?.trim().toLowerCase();
  return wanted && Object.hasOwn(LEVEL_ORDER, wanted) ? LEVEL_ORDER[wanted as Level] : LEVEL_ORDER.info;
}

function clip(value: unknown): { value: unknown; clipped: boolean } {
  if (typeof value === 'string' && value.length > MAX_STRING) return { value: value.slice(0, MAX_STRING), clipped: true };
  return { value, clipped: false };
}

function render(level: Level, logger: string, message: string, fields: LogFields | undefined): string {
  const base: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    message,
    service: SERVICE,
    version: resolveVersion(),
    env: resolveEnv(),
    logger,
  };
  let truncated = false;
  for (const [key, raw] of Object.entries(fields ?? {})) {
    if (raw === undefined || FORBIDDEN_KEYS.has(key) || RESERVED_KEYS.has(key)) continue;
    if (key === 'error' && raw && typeof raw === 'object') {
      const { type, code, message: errorMessage } = raw as NonNullable<LogFields['error']>;
      const clippedMessage = errorMessage === undefined ? undefined : clip(errorMessage);
      truncated ||= clippedMessage?.clipped ?? false;
      base.error = { type, ...(code ? { code } : {}), ...(clippedMessage ? { message: clippedMessage.value } : {}) };
      continue;
    }
    const { value, clipped } = clip(raw);
    truncated ||= clipped;
    base[key] = value;
  }
  if (truncated) base.truncated = true;
  let line = JSON.stringify(base);
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
    const core = ['timestamp', 'level', 'message', 'service', 'version', 'env', 'logger', 'requestId', 'error'];
    const slim: Record<string, unknown> = { truncated: true };
    for (const key of core) if (key in base) slim[key] = base[key];
    line = JSON.stringify(slim);
  }
  return line;
}

export function createLogger(name: string): Logger {
  const emit = (level: Level, message: string, fields?: LogFields): void => {
    if (LEVEL_ORDER[level] < minLevel()) return;
    try {
      sink(render(level, name, message, fields));
    } catch {
      // Logging must never fail a request.
    }
  };
  return {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}
