/**
 * @arcaai/vox - Telemetry (TASK-1071)
 *
 * Distributed tracing through the OpenTelemetry API ONLY — never an OTel SDK. `@opentelemetry/api`
 * is an OPTIONAL peer dependency, loaded lazily: when the host has not installed it, or has not
 * registered a tracer provider / propagator, every call below is a no-op and nothing throws. The
 * host owns the provider, the sampler and the exporter (OD-1).
 *
 * What the SDK emits per `AgenticClient` call (frozen contract, TASK-1071 §5):
 *
 *   - a logical INTERNAL span `hope.<resource>.<op>` (e.g. `hope.consultations.open`), parented on
 *     the host's active context;
 *   - per HTTP attempt, a CLIENT span `{METHOD} {routeTemplate}` under it — unless
 *     `instrumentHttp: false` (the host already auto-instruments `fetch`);
 *   - a W3C `traceparent`/`tracestate` written by `propagation.inject` — never one derived from
 *     the logger's correlation id (that was a trace nobody started).
 *
 * Span names and attributes carry ROUTE TEMPLATES (`/consultations/:id/summary`), never ids,
 * query strings or bodies; the attribute set is the contract's allow-list.
 */

/** This package's npm name — the tracer name and `hope.sdk.name`. */
export const SDK_NAME = '@arcaai/vox';

/**
 * Substituted at build time when `tsup.config.ts` defines it (esbuild `define`); undeclared at
 * runtime otherwise. The literal fallback is pinned to `package.json#version` by
 * `telemetry.task1071.test.ts`, so a version bump that forgets it fails a test instead of
 * shipping a wrong `hope.sdk.version`.
 */
declare const __VOX_VERSION__: string | undefined;

/** This package's version — `hope.sdk.version` and the tracer version. */
export const SDK_VERSION: string = typeof __VOX_VERSION__ === 'string' ? __VOX_VERSION__ : '5.0.1';

// =============================================================================
// Ids and route templates
// =============================================================================

/**
 * A UUIDv7 (RFC 9562): 48-bit Unix-ms timestamp, version 7, variant 10, random tail. The gateway
 * adopts a well-formed inbound `X-Request-Id` (`apps/api/src/request-id.ts`), so the id the SDK
 * mints is the one every gateway log line and the error body's `correlationId` carry.
 */
export function uuidv7(): string {
  const bytes = new Uint8Array(16);
  const cryptoApi = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const ts = Date.now();
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(ts / 2 ** (8 * (5 - i))) & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
const HEX_SEGMENT = /^[0-9a-f]{12,}$/i;
const OPAQUE_SEGMENT = /^[A-Za-z0-9_.~-]{16,}$/;

/** A path segment that names a row rather than a route. Over-templating is the safe direction. */
function isIdSegment(segment: string): boolean {
  if (segment.length === 0) return false;
  if (UUID_SEGMENT.test(segment) || NUMERIC_SEGMENT.test(segment) || HEX_SEGMENT.test(segment)) return true;
  if (segment.includes('@') || segment.includes('%')) return true;
  return OPAQUE_SEGMENT.test(segment) && /\d/.test(segment);
}

/**
 * `/consultations/0190…/attachments/42/complete?token=x` → `/consultations/:id/attachments/:id/complete`.
 * Query string and fragment are dropped entirely — they are where tokens and filters live.
 */
export function toRouteTemplate(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? '';
  return bare
    .split('/')
    .map((segment) => (isIdSegment(segment) ? ':id' : segment))
    .join('/');
}

/** Rewrite every path-looking token inside free text to its route template (log bodies). */
export function templatePathsInText(text: string): string {
  return text.replace(/\/[^\s"'`]*/g, (token) => toRouteTemplate(token));
}

const REST_VERBS: Record<string, string> = { POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' };

function opPart(segment: string): string {
  return segment.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

/**
 * The logical operation name `hope.<resource>.<op>` for a request: the first static segment is
 * the resource, the remaining static segments are the operation; a bare resource falls back to a
 * REST verb (`list` / `get` / `create` / `update` / `delete`).
 */
export function logicalOperationName(method: string, template: string): string {
  const segments = template.split('/').filter((s) => s.length > 0);
  const statics = segments.filter((s) => s !== ':id').map(opPart);
  const resource = statics[0] ?? 'root';
  if (statics.length > 1) return ['hope', ...statics].join('.');
  const upper = method.toUpperCase();
  const verb = upper === 'GET' ? (segments[segments.length - 1] === ':id' ? 'get' : 'list') : (REST_VERBS[upper] ?? opPart(upper));
  return `hope.${resource}.${verb}`;
}

// =============================================================================
// The optional OpenTelemetry API
// =============================================================================

/** The slice of a span the SDK touches. */
interface OtelSpanLike {
  setAttribute(key: string, value: unknown): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  end(): void;
}

/** The slice of `@opentelemetry/api` the SDK touches — typed locally so the peer stays optional. */
export interface OtelApiLike {
  trace: {
    getTracer(
      name: string,
      version?: string,
    ): { startSpan(name: string, options?: Record<string, unknown>, context?: unknown): OtelSpanLike | undefined };
    setSpan(context: unknown, span: OtelSpanLike): unknown;
  };
  context: { active(): unknown; with<T>(context: unknown, fn: () => T): T };
  propagation: { inject(context: unknown, carrier: Record<string, string>): void };
  SpanKind?: { INTERNAL?: number; CLIENT?: number };
  SpanStatusCode?: { ERROR?: number };
}

function isUsableApi(candidate: unknown): candidate is OtelApiLike {
  const api = candidate as Partial<OtelApiLike> | null | undefined;
  return (
    !!api &&
    typeof api.trace?.getTracer === 'function' &&
    typeof api.trace?.setSpan === 'function' &&
    typeof api.context?.active === 'function' &&
    typeof api.context?.with === 'function' &&
    typeof api.propagation?.inject === 'function'
  );
}

let apiPromise: Promise<OtelApiLike | null> | null = null;
let apiResolved: OtelApiLike | null | undefined;

/**
 * Lazily import `@opentelemetry/api` once. Resolves `null` when the peer is absent or is not an
 * API this SDK can drive — never rejects.
 */
export function loadOtelApi(): Promise<OtelApiLike | null> {
  if (apiResolved !== undefined) return Promise.resolve(apiResolved);
  if (!apiPromise) {
    // The literal specifier is deliberate: bundlers resolve it (or externalise the peer). `as
    // string` only stops `tsc` from requiring the optional peer's types at compile time.
    apiPromise = import('@opentelemetry/api' as string)
      .then((mod: unknown) => {
        const m = mod as { default?: unknown };
        if (isUsableApi(m)) return m;
        if (isUsableApi(m?.default)) return m.default;
        return null;
      })
      .catch(() => null)
      .then((api) => {
        apiResolved = api;
        return api;
      });
  }
  return apiPromise;
}

/** The API when it has already been resolved — `undefined` while the lazy import is pending. */
export function loadedOtelApi(): OtelApiLike | null | undefined {
  return apiResolved;
}

/**
 * Write the ACTIVE context's `traceparent`/`tracestate` into `headers` — for the call paths
 * that start no span of their own (multipart, raw streams). No-op without a resolved API.
 */
export function injectActiveContext(headers: Record<string, string>): void {
  const api = apiResolved;
  if (!api) return;
  try {
    api.propagation.inject(api.context.active(), headers);
  } catch {
    // A broken propagator must never break a request.
  }
}

// =============================================================================
// Call / attempt spans
// =============================================================================

/** How an attempt or a call ended — no bodies, no messages. */
export interface CallOutcome {
  status?: number;
  /** The gateway's machine-readable code, else the SDK error code. */
  code?: string;
  error?: unknown;
}

/** One HTTP attempt of a logical call. */
export interface AttemptTrace {
  /** Write W3C trace headers for THIS attempt. */
  inject(headers: Record<string, string>): void;
  /** Run `fn` with this attempt's context active (so a host fetch instrumentation parents on it). */
  run<T>(fn: () => T): T;
  end(outcome: CallOutcome): void;
}

/** One logical SDK call — spans every retry of it. */
export interface CallTrace {
  attempt(): AttemptTrace;
  end(outcome?: CallOutcome): void;
}

export interface StartCallInput {
  method: string;
  endpoint: string;
  baseUrl: string;
  requestId: string;
  /** `false` when the host already instruments `fetch` — the SDK then emits only the logical span. */
  instrumentHttp?: boolean;
}

const NOOP_ATTEMPT: AttemptTrace = {
  inject: () => undefined,
  run: (fn) => fn(),
  end: () => undefined,
};

const NOOP_CALL: CallTrace = {
  attempt: () => NOOP_ATTEMPT,
  end: () => undefined,
};

function serverAddress(baseUrl: string): string | undefined {
  try {
    return new URL(baseUrl).hostname || undefined;
  } catch {
    return undefined;
  }
}

function errorTypeOf(outcome: CallOutcome): string | undefined {
  if (outcome.status !== undefined && outcome.status >= 400) return String(outcome.status);
  const err = outcome.error as { name?: unknown; context?: { status?: unknown } } | undefined;
  if (err && typeof err.context?.status === 'number' && err.context.status >= 400) return String(err.context.status);
  if (err && typeof err.name === 'string') return err.name;
  return outcome.error !== undefined ? 'Error' : undefined;
}

function finish(api: OtelApiLike, span: OtelSpanLike, outcome: CallOutcome): void {
  if (outcome.status !== undefined) span.setAttribute('http.response.status_code', outcome.status);
  const errorType = errorTypeOf(outcome);
  if (errorType !== undefined) {
    span.setAttribute('error.type', errorType);
    if (outcome.code) span.setAttribute('hope.error.code', outcome.code);
    const name = (outcome.error as { name?: unknown } | undefined)?.name;
    if (typeof name === 'string') span.setAttribute('exception.type', name);
    span.setStatus({ code: api.SpanStatusCode?.ERROR ?? 2 });
  }
  span.end();
}

/**
 * Start the logical span for one SDK call. Returns no-op handles when `api` is `null` or the
 * API misbehaves — tracing can degrade, the request cannot.
 */
export function startCall(api: OtelApiLike | null | undefined, input: StartCallInput): CallTrace {
  if (!api) return NOOP_CALL;
  try {
    const template = toRouteTemplate(input.endpoint);
    const method = input.method.toUpperCase();
    const operation = logicalOperationName(method, template);
    const tracer = api.trace.getTracer(SDK_NAME, SDK_VERSION);
    const common: Record<string, unknown> = {
      'hope.sdk.name': SDK_NAME,
      'hope.sdk.version': SDK_VERSION,
      'hope.operation': operation,
      'hope.request_id': input.requestId,
      'http.request.method': method,
      'url.template': template,
    };
    const parent = api.context.active();
    const logical = tracer.startSpan(operation, { kind: api.SpanKind?.INTERNAL ?? 0, attributes: common }, parent);
    if (!logical || typeof logical.end !== 'function') return NOOP_CALL;
    const logicalCtx = api.trace.setSpan(parent, logical);
    const address = serverAddress(input.baseUrl);

    return {
      attempt(): AttemptTrace {
        try {
          let span: OtelSpanLike | undefined;
          let ctx = logicalCtx;
          if (input.instrumentHttp !== false) {
            const attrs = address ? { ...common, 'server.address': address } : common;
            span = tracer.startSpan(`${method} ${template}`, { kind: api.SpanKind?.CLIENT ?? 2, attributes: attrs }, logicalCtx);
            if (span && typeof span.end === 'function') ctx = api.trace.setSpan(logicalCtx, span);
            else span = undefined;
          }
          return {
            inject(headers) {
              try {
                api.propagation.inject(ctx, headers);
              } catch {
                // ignore — see injectActiveContext
              }
            },
            run(fn) {
              // Only a failure of the CONTEXT MANAGER falls back; an error thrown by `fn` itself
              // must propagate exactly once, never trigger a second call.
              let invoked = false;
              try {
                return api.context.with(ctx, () => {
                  invoked = true;
                  return fn();
                });
              } catch (error) {
                if (invoked) throw error;
                return fn();
              }
            },
            end(outcome) {
              if (!span) return;
              try {
                finish(api, span, outcome);
              } catch {
                // ignore
              }
            },
          };
        } catch {
          return NOOP_ATTEMPT;
        }
      },
      end(outcome = {}) {
        try {
          finish(api, logical, outcome);
        } catch {
          // ignore
        }
      },
    };
  } catch {
    return NOOP_CALL;
  }
}
