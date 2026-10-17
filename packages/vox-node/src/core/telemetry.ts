/**
 * Observability for `@arcaai/vox-node` (TASK-1071): traces through the OPTIONAL
 * `@opentelemetry/api` peer, a host-injectable logger, and request lifecycle hooks.
 *
 * ## The dependency model
 *
 * A library depends on the OpenTelemetry API, never on an SDK: the APPLICATION registers the
 * tracer provider, sampler, propagator and exporter, and every call this module makes is a no-op
 * until it does. The API is an optional peer (`peerDependenciesMeta.optional`), so this package
 * still ships zero runtime dependencies — and when the API is not installed at all, every function
 * here degrades to "no spans, no `traceparent`", never to a throw.
 *
 * The API is loaded LAZILY, on the first `Telemetry` construction: synchronously through
 * `process.getBuiltinModule('node:module')` (Node ≥ 22.3, resolved from the host's working
 * directory), else through a dynamic `import()` resolved from this package. On the asynchronous
 * path the HTTP layer awaits the load, so its spans are never missed; a logical span opened in the
 * same tick as construction is (the API is not there yet), which is the only cost of laziness.
 *
 * ## What a span may carry
 *
 * Only {@link ALLOWED_ATTRIBUTE_KEYS}. Never a patient, consultation, user or run id, never a URL
 * path with an id in it (span names use {@link toUrlTemplate}), never a body, never a header other
 * than the propagation pair, and never an exception MESSAGE — `exception.type` only. That is the
 * frozen contract in `docs/implementation/TASK-1071-SDK-Observability/README.md` §5, and the same
 * list the collector's `redaction/phi` processor allows.
 */

import { resolveSdkVersion } from './version';

/** The tracer / logger name — this package's npm name (frozen contract). */
export const SDK_NAME = '@arcaai/vox-node';
/** The tracer version — this package's own version (see `core/version.ts`). */
export const SDK_VERSION = resolveSdkVersion();

const OTEL_API_MODULE = '@opentelemetry/api';

/** Every attribute key this SDK will ever stamp on a span. Anything else is a contract change. */
export const ALLOWED_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  'hope.sdk.name',
  'hope.sdk.version',
  'hope.operation',
  'hope.request_id',
  'hope.error.code',
  'hope.credential_class',
  'http.request.method',
  'http.response.status_code',
  'url.template',
  'server.address',
  'error.type',
  'exception.type',
]);

// ─── Logger ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Structured logger hook — pino-, winston- and console-compatible. Every method is optional, so a
 * partial logger (only `warn` + `error`, say) is valid.
 *
 * **PHI safety**: no request or response BODY, transcript, summary or error message is ever passed
 * to a `HopeLogger`. `fields` carries only the hook context below (operation, method, URL TEMPLATE,
 * attempt, request id, status, duration, error class and code).
 */
export interface HopeLogger {
  debug?(message: string, fields?: Record<string, unknown>): void;
  info?(message: string, fields?: Record<string, unknown>): void;
  warn?(message: string, fields?: Record<string, unknown>): void;
  error?(message: string, fields?: Record<string, unknown>): void;
}

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * The opt-in console logger: `HOPE_LOG=debug|info|warn|error` logs at that level and above to
 * `console`; unset or unrecognised answers `undefined` — the SDK is silent by default.
 */
export function loggerFromEnv(env: Record<string, string | undefined> = readProcessEnv()): HopeLogger | undefined {
  const threshold = LOG_LEVELS.indexOf((env.HOPE_LOG ?? '').trim().toLowerCase() as LogLevel);
  if (threshold < 0) return undefined;
  const at = (level: LogLevel) =>
    LOG_LEVELS.indexOf(level) < threshold
      ? undefined
      : (message: string, fields?: Record<string, unknown>) => {
          const line = `[${SDK_NAME}] ${message}`;
          if (fields === undefined) console[level](line);
          else console[level](line, fields);
        };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}

function readProcessEnv(): Record<string, string | undefined> {
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
}

// ─── Hooks ──────────────────────────────────────────────────────────────────────────────────────

/** The context every hook receives. No bodies, no headers, no ids from the URL. */
export interface HopeRequestHookContext {
  /** The logical operation (`hope.consultations.open`), or `{METHOD} {urlTemplate}` outside one. */
  operation: string;
  method: string;
  /** The gateway path with every id replaced by `:id` — see {@link toUrlTemplate}. */
  urlTemplate: string;
  /** 0 for the first attempt; a retry increments it. On `onRetry` it is the attempt that FAILED. */
  attempt: number;
  /** The `X-Request-Id` this call sent — the same on every retry. */
  requestId: string;
  /** The response status, once one arrived. */
  status?: number;
  /** Wall time of the attempt, header-arrival, in ms (`onResponse` only). */
  durationMs?: number;
  /** The failure (`onRetry`, `onError`). A `HopeAPIError`'s message is already redacted. */
  error?: unknown;
}

/** Request lifecycle hooks. Each is called synchronously; a hook that throws is logged and ignored. */
export interface HopeHooks {
  /** Before each attempt is sent. */
  onRequest?(ctx: HopeRequestHookContext): void;
  /** When an attempt's response headers arrive — any status. */
  onResponse?(ctx: HopeRequestHookContext): void;
  /** When a failed attempt is about to be retried. */
  onRetry?(ctx: HopeRequestHookContext): void;
  /** Once, when the call finally fails. */
  onError?(ctx: HopeRequestHookContext): void;
}

// ─── URL templates ──────────────────────────────────────────────────────────────────────────────

const STATIC_SEGMENT = /^[a-z]+(?:[-_][a-z]+)*$/;
const MAX_STATIC_SEGMENT_LENGTH = 40;

/**
 * The gateway-relative path as a route template: `consultations/0192…/close` →
 * `/api/v1/consultations/:id/close`. The query string is dropped.
 *
 * The SDK does not know the gateway's route table, so this is a SHAPE rule, deliberately biased to
 * over-template: a segment survives only if it is lowercase letters joined by `-`/`_` (every
 * static HOPE route segment is) and at most 40 characters. Anything with a digit, an uppercase
 * letter, a percent-escape or punctuation — every UUID, numeric id, external reference and most
 * slugs — becomes `:id`. A purely alphabetic slug (`soap`) survives; that is a tenant-authored
 * product name, not a person's identifier.
 */
export function toUrlTemplate(path: string): string {
  const withoutQuery = path.split('?', 1)[0] ?? '';
  const segments = withoutQuery.split('/').filter((segment) => segment.length > 0);
  if (segments[0] === 'api' && segments[1] === 'v1') segments.splice(0, 2);
  const templated = segments.map((segment) => (STATIC_SEGMENT.test(segment) && segment.length <= MAX_STATIC_SEGMENT_LENGTH ? segment : ':id'));
  return `/api/v1/${templated.join('/')}`;
}

// ─── The optional OpenTelemetry API (structural subset) ─────────────────────────────────────────

type AttributeValue = string | number | boolean;

/** The slice of an OTel `Span` this module calls. Structural, so the API's types never leak into this package's `.d.ts`. */
export interface OtelSpanLike {
  setAttribute(key: string, value: AttributeValue): unknown;
  setStatus(status: { code: number }): unknown;
  end(): void;
}

/** The slice of an OTel `Tracer` this module calls. */
export interface OtelTracerLike {
  startSpan(name: string, options?: { kind?: number; attributes?: Record<string, AttributeValue> }, context?: unknown): OtelSpanLike;
}

/** The slice of `@opentelemetry/api` this module calls. The real module satisfies it. */
export interface OtelApiLike {
  trace: { getTracer(name: string, version?: string): OtelTracerLike; setSpan(context: unknown, span: OtelSpanLike): unknown };
  context: { active(): unknown; with<R>(context: unknown, fn: () => R): R };
  propagation: { inject(context: unknown, carrier: Record<string, string>): void };
  SpanKind: { INTERNAL: number; CLIENT: number };
  SpanStatusCode: { ERROR: number };
}

function asOtelApi(mod: unknown): OtelApiLike | null {
  const candidate = (mod as { trace?: unknown; default?: unknown } | null | undefined) ?? undefined;
  const api = (candidate?.trace ? candidate : (candidate?.default as { trace?: unknown } | undefined)) as Partial<OtelApiLike> | undefined;
  return api?.trace && api.context && api.propagation && api.SpanKind && api.SpanStatusCode ? (api as OtelApiLike) : null;
}

/**
 * Synchronous probe for the API. `undefined` means "could not tell synchronously" (no
 * `process.getBuiltinModule`, or the module did not resolve from the working directory) — the
 * caller then tries {@link loadOtelApi}. Never throws.
 */
export function loadOtelApiSync(requireFn: ((id: string) => unknown) | undefined = hostRequire()): OtelApiLike | null | undefined {
  if (!requireFn) return undefined;
  try {
    return asOtelApi(requireFn(OTEL_API_MODULE)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Asynchronous load of the API, resolved from this package. `null` when absent. Never rejects. */
export async function loadOtelApi(importer: () => Promise<unknown> = () => import('@opentelemetry/api')): Promise<OtelApiLike | null> {
  try {
    return asOtelApi(await importer());
  } catch {
    return null;
  }
}

interface ProcessLike {
  cwd?(): string;
  getBuiltinModule?(id: string): unknown;
}

function processLike(): ProcessLike | undefined {
  return (globalThis as { process?: ProcessLike }).process;
}

function hostRequire(): ((id: string) => unknown) | undefined {
  const proc = processLike();
  try {
    const nodeModule = proc?.getBuiltinModule?.('node:module') as { createRequire?(path: string): (id: string) => unknown } | undefined;
    if (!nodeModule?.createRequire || !proc?.cwd) return undefined;
    return nodeModule.createRequire(`${proc.cwd()}/`);
  } catch {
    return undefined;
  }
}

/** Probed once per process: every `Telemetry` shares the answer. */
let probedApi: Promise<OtelApiLike | null> | OtelApiLike | null | undefined;

function probeOtelApi(): Promise<OtelApiLike | null> | OtelApiLike | null {
  if (probedApi !== undefined) return probedApi;
  const sync = loadOtelApiSync();
  if (sync !== undefined) {
    probedApi = sync;
    return sync;
  }
  const pending = loadOtelApi().then((api) => {
    probedApi = api;
    return api;
  });
  probedApi = pending;
  return pending;
}

// ─── The operation name, carried across awaits ──────────────────────────────────────────────────

interface OperationStore {
  run<R>(operation: string, fn: () => R): R;
  getStore(): string | undefined;
}

/**
 * `AsyncLocalStorage`, when the runtime has one, reached without a static `node:` import (this
 * package also runs on edge runtimes). Without it the operation name is simply unknown to the
 * transport and hooks see `{METHOD} {urlTemplate}` instead.
 */
function createOperationStore(): OperationStore | undefined {
  try {
    const hooks = processLike()?.getBuiltinModule?.('node:async_hooks') as { AsyncLocalStorage?: new () => OperationStore } | undefined;
    return hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage() : undefined;
  } catch {
    return undefined;
  }
}

// ─── Telemetry ──────────────────────────────────────────────────────────────────────────────────

/** Which credential class a client carries — a label, never the credential. */
export type HopeCredentialClass = 'api_key' | 'service_account' | 'none';

/** Construction options for {@link Telemetry}. */
export interface TelemetryOptions {
  /**
   * The OTel API to use. Omitted → loaded lazily (see the module docstring); `null` → disabled.
   * Tests inject it; an integrator normally never sets it.
   */
  otel?: OtelApiLike | null;
  logger?: HopeLogger;
  hooks?: HopeHooks;
  /** `false` skips the SDK's own CLIENT span — for a host that already auto-instruments `fetch`. `traceparent` is still sent. Default `true`. */
  instrumentHttp?: boolean;
  credentialClass?: HopeCredentialClass;
}

/** One HTTP call (all its attempts) as the transport sees it. */
export interface HttpCall {
  readonly operation: string;
  readonly method: string;
  readonly urlTemplate: string;
  readonly requestId: string;
  readonly serverAddress?: string;
  /** The attempt in flight (or last made). */
  attempt: number;
}

/** One attempt of an {@link HttpCall}. */
export interface HttpAttempt {
  /** Write `traceparent`/`tracestate` into the outgoing headers (a caller-set value wins). */
  inject(headers: Headers): void;
  /** Response headers arrived. Fires `onResponse`. */
  responded(status: number, durationMs: number): void;
  /** The attempt is over. `error` set when it failed (an error response, or no response at all). */
  end(error?: unknown): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errorClass(err: unknown): string {
  return err instanceof Error && err.name ? err.name : typeof err;
}

function errorCode(err: unknown): string | undefined {
  return isRecord(err) && typeof err.code === 'string' ? err.code : undefined;
}

function errorStatus(err: unknown): number | undefined {
  return isRecord(err) && typeof err.status === 'number' && err.status > 0 ? err.status : undefined;
}

function isAsyncGenerator(value: unknown): value is AsyncGenerator<unknown, unknown, unknown> {
  return (
    isRecord(value) &&
    typeof value.next === 'function' &&
    typeof value.return === 'function' &&
    typeof value.throw === 'function' &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  );
}

/**
 * The per-client observability context: tracer, logger, hooks. One instance is shared by the
 * client's transports; a `Transport` built without one gets a silent default.
 */
export class Telemetry {
  readonly logger?: HopeLogger;
  readonly hooks?: HopeHooks;
  readonly instrumentHttp: boolean;
  readonly credentialClass?: HopeCredentialClass;
  /** Settles once the OTel API probe finished. The transport awaits it before its first attempt. */
  readonly ready: Promise<void>;

  #api: OtelApiLike | null | undefined;
  #tracer: OtelTracerLike | undefined;
  readonly #operations = createOperationStore();

  constructor(options: TelemetryOptions = {}) {
    this.logger = options.logger;
    this.hooks = options.hooks;
    this.instrumentHttp = options.instrumentHttp !== false;
    this.credentialClass = options.credentialClass;
    const api = options.otel !== undefined ? options.otel : probeOtelApi();
    if (api instanceof Promise) {
      this.ready = api.then((loaded) => {
        this.#api = loaded;
      });
    } else {
      this.#api = api;
      this.ready = Promise.resolve();
    }
  }

  /** `true` once the API probe has an answer (present or absent). */
  get loaded(): boolean {
    return this.#api !== undefined;
  }

  /** The logical operation the current async context runs in, if any. */
  currentOperation(): string | undefined {
    return this.#operations?.getStore();
  }

  /**
   * Run `fn` as the logical operation `operation` (`hope.<resource>.<op>`): an INTERNAL span that
   * parents every HTTP span `fn` causes, and the name the hooks and logger report.
   *
   * The span ends when `fn`'s result settles — a native promise is followed (and a NEW promise
   * returned, so an unawaited rejection stays unhandled exactly as before), an async generator is
   * followed until it finishes or is closed, and any other value ends it at once.
   */
  runOperation<T>(operation: string, fn: () => T): T {
    const api = this.#api;
    const tracer = this.#tracerOrUndefined();
    const span =
      api && tracer
        ? tracer.startSpan(operation, { kind: api.SpanKind.INTERNAL, attributes: { ...this.#baseAttributes(), 'hope.operation': operation } })
        : undefined;
    const spanContext = api && span ? api.trace.setSpan(api.context.active(), span) : undefined;
    const store = this.#operations;
    const within = <R>(work: () => R): R => {
      const named = store ? () => store.run(operation, work) : work;
      return api && spanContext !== undefined ? api.context.with(spanContext, named) : named();
    };
    let settled = false;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      if (!span || !api) return;
      if (err !== undefined) this.#markError(api, span, err);
      span.end();
    };

    let result: T;
    try {
      result = within(fn);
    } catch (err) {
      finish(err);
      throw err;
    }
    if (result instanceof Promise) {
      return result.then(
        (value: unknown) => {
          finish();
          return value;
        },
        (err: unknown) => {
          finish(err);
          throw err;
        },
      ) as T;
    }
    if (isAsyncGenerator(result)) return wrapAsyncGenerator(result, within, finish) as T;
    finish();
    return result;
  }

  /** Describe one HTTP call. `path` is gateway-relative; `baseUrl` supplies `server.address`. */
  describeCall(input: { method: string; path: string; baseUrl: string; requestId: string }): HttpCall {
    const urlTemplate = toUrlTemplate(input.path);
    let serverAddress: string | undefined;
    try {
      serverAddress = new URL(input.baseUrl).hostname || undefined;
    } catch {
      serverAddress = undefined;
    }
    return {
      operation: this.currentOperation() ?? `${input.method} ${urlTemplate}`,
      method: input.method,
      urlTemplate,
      requestId: input.requestId,
      serverAddress,
      attempt: 0,
    };
  }

  /** Begin one attempt of `call`: the CLIENT span (unless `instrumentHttp: false`) and `onRequest`. */
  startAttempt(call: HttpCall, attempt: number): HttpAttempt {
    call.attempt = attempt;
    this.#emit('onRequest', 'debug', 'hope.request', this.#context(call));

    const api = this.#api;
    const tracer = this.#tracerOrUndefined();
    const span =
      api && tracer && this.instrumentHttp
        ? tracer.startSpan(`${call.method} ${call.urlTemplate}`, {
            kind: api.SpanKind.CLIENT,
            attributes: {
              ...this.#baseAttributes(),
              'hope.operation': call.operation,
              'hope.request_id': call.requestId,
              'http.request.method': call.method,
              'url.template': call.urlTemplate,
              ...(call.serverAddress ? { 'server.address': call.serverAddress } : {}),
            },
          })
        : undefined;
    let status: number | undefined;
    let ended = false;

    return {
      inject: (headers) => {
        if (!api) return;
        const active = api.context.active();
        const carrier: Record<string, string> = {};
        try {
          api.propagation.inject(span ? api.trace.setSpan(active, span) : active, carrier);
        } catch {
          return;
        }
        for (const [key, value] of Object.entries(carrier)) if (!headers.has(key)) headers.set(key, value);
      },
      responded: (responseStatus, durationMs) => {
        status = responseStatus;
        span?.setAttribute('http.response.status_code', responseStatus);
        this.#emit('onResponse', 'debug', 'hope.response', { ...this.#context(call), status: responseStatus, durationMs });
      },
      end: (error) => {
        if (ended) return;
        ended = true;
        if (!span || !api) return;
        if (error !== undefined || (status !== undefined && status >= 400)) {
          span.setStatus({ code: api.SpanStatusCode.ERROR });
          span.setAttribute('error.type', status !== undefined && status >= 400 ? String(status) : errorClass(error));
          if (status === undefined && error !== undefined) span.setAttribute('exception.type', errorClass(error));
          const code = errorCode(error);
          if (code) span.setAttribute('hope.error.code', code);
        }
        span.end();
      },
    };
  }

  /** A failed attempt of `call` is about to be retried. */
  retrying(call: HttpCall, error: unknown): void {
    this.#emit(
      'onRetry',
      'warn',
      'hope.retry',
      { ...this.#context(call), status: errorStatus(error), error },
      { errorType: errorClass(error), code: errorCode(error) },
    );
  }

  /** `call` failed for good. */
  failed(call: HttpCall, error: unknown): void {
    this.#emit(
      'onError',
      'warn',
      'hope.error',
      { ...this.#context(call), status: errorStatus(error), error },
      { errorType: errorClass(error), code: errorCode(error) },
    );
  }

  #tracerOrUndefined(): OtelTracerLike | undefined {
    const api = this.#api;
    if (!api) return undefined;
    try {
      this.#tracer ??= api.trace.getTracer(SDK_NAME, SDK_VERSION);
    } catch {
      return undefined;
    }
    return this.#tracer;
  }

  #baseAttributes(): Record<string, AttributeValue> {
    return {
      'hope.sdk.name': SDK_NAME,
      'hope.sdk.version': SDK_VERSION,
      ...(this.credentialClass ? { 'hope.credential_class': this.credentialClass } : {}),
    };
  }

  #markError(api: OtelApiLike, span: OtelSpanLike, err: unknown): void {
    span.setStatus({ code: api.SpanStatusCode.ERROR });
    span.setAttribute('error.type', errorClass(err));
    span.setAttribute('exception.type', errorClass(err));
    const code = errorCode(err);
    if (code) span.setAttribute('hope.error.code', code);
  }

  #context(call: HttpCall): HopeRequestHookContext {
    return { operation: call.operation, method: call.method, urlTemplate: call.urlTemplate, attempt: call.attempt, requestId: call.requestId };
  }

  /** Call one hook and the logger. Neither may break a request: a throwing hook is logged; a throwing logger is ignored. */
  #emit(hook: keyof HopeHooks, level: LogLevel, message: string, ctx: HopeRequestHookContext, extraFields: Record<string, unknown> = {}): void {
    const { error: _error, ...loggable } = ctx;
    const fields: Record<string, unknown> = { ...loggable };
    for (const [key, value] of Object.entries(extraFields)) if (value !== undefined) fields[key] = value;
    for (const key of Object.keys(fields)) if (fields[key] === undefined) delete fields[key];
    this.#log(level, message, fields);
    const fn = this.hooks?.[hook];
    if (!fn) return;
    try {
      fn.call(this.hooks, ctx);
    } catch (err) {
      this.#log('warn', 'hope.hook_failed', { hook, errorType: errorClass(err) });
    }
  }

  #log(level: LogLevel, message: string, fields: Record<string, unknown>): void {
    try {
      this.logger?.[level]?.(message, fields);
    } catch {
      // A broken logger must not break a request.
    }
  }
}

/**
 * Follow an async generator: each step runs inside the operation's context (so its HTTP spans are
 * parented and its hooks named), and `finish` fires once — on completion, on `return()`, or on a
 * throw.
 */
function wrapAsyncGenerator(
  gen: AsyncGenerator<unknown, unknown, unknown>,
  within: <R>(work: () => R) => R,
  finish: (err?: unknown) => void,
): AsyncGenerator<unknown, unknown, unknown> {
  const step = async (call: () => Promise<IteratorResult<unknown, unknown>>): Promise<IteratorResult<unknown, unknown>> => {
    try {
      const result = await within(call);
      if (result.done) finish();
      return result;
    } catch (err) {
      finish(err);
      throw err;
    }
  };
  const wrapped: AsyncGenerator<unknown, unknown, unknown> = {
    next: (...args: [] | [unknown]) => step(() => gen.next(...args)),
    return: (value: unknown) => step(() => gen.return(value)),
    throw: (err: unknown) => step(() => gen.throw(err)),
    [Symbol.asyncIterator]() {
      return wrapped;
    },
    [Symbol.asyncDispose]: async () => {
      await wrapped.return(undefined);
    },
  };
  return wrapped;
}

// ─── Resource instrumentation ───────────────────────────────────────────────────────────────────

/** Resources nest at most `consultations.recording`, `admin.<area>`; the bound is a guard, not a feature. */
const MAX_RESOURCE_DEPTH = 3;

function isResourceInstance(value: unknown): value is object {
  if (!isRecord(value) || Array.isArray(value)) return false;
  const name = (Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null)?.constructor?.name ?? '';
  return name.endsWith('Resource') || name.endsWith('Namespace');
}

/**
 * Wrap a resource so every method call runs as the logical operation `<path>.<method>` — e.g.
 * `hope.consultations.open`, `hope.consultations.recording.start`,
 * `hope.admin.agent.agentAssignmentAdminFetchAll` — through {@link Telemetry.runOperation}.
 *
 * Done here, at the client boundary, rather than in each resource, so the generated admin plane is
 * covered without touching generated code. Nested properties whose class name ends in `Resource` or
 * `Namespace` are wrapped the same way; anything else passes through untouched. Methods run with
 * `this` bound to the REAL resource, so private fields work and a resource's internal calls to its
 * own methods do not open a second span. Wrappers and nested proxies are cached, so
 * `hope.jobs.get === hope.jobs.get` still holds, and `instanceof` is preserved.
 */
export function instrumentResource<T extends object>(telemetry: Telemetry, path: string, target: T, depth = 0): T {
  const methods = new Map<PropertyKey, { fn: unknown; wrapper: unknown }>();
  const children = new Map<PropertyKey, { value: object; proxy: object }>();
  return new Proxy(target, {
    get(obj, prop) {
      const value: unknown = Reflect.get(obj, prop, obj);
      if (typeof prop === 'symbol' || prop === 'constructor') return value;
      if (typeof value === 'function') {
        const cached = methods.get(prop);
        if (cached?.fn === value) return cached.wrapper;
        const operation = `${path}.${prop}`;
        const fn = value as (...args: unknown[]) => unknown;
        const wrapper = (...args: unknown[]) => telemetry.runOperation(operation, () => fn.apply(obj, args));
        methods.set(prop, { fn: value, wrapper });
        return wrapper;
      }
      if (depth < MAX_RESOURCE_DEPTH && isResourceInstance(value)) {
        const cached = children.get(prop);
        if (cached?.value === value) return cached.proxy;
        const proxy = instrumentResource(telemetry, `${path}.${prop}`, value, depth + 1);
        children.set(prop, { value, proxy });
        return proxy;
      }
      return value;
    },
  });
}
