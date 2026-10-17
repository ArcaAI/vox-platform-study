/**
 * `fetch` wrapper: builds auth/tenant/content-type/user-agent headers,
 * composes a per-request timeout with an optional caller `AbortSignal`,
 * maps non-2xx responses to the {@link HopeAPIError} hierarchy, and drives
 * {@link executeWithRetry}. `fetch` is always injectable — this module
 * itself never references the network beyond calling whatever `fetch`
 * implementation it was given (defaulting to the global one).
 */

import { APIConnectionError, APITimeoutError, fromResponse } from './errors';
import { generateUuidV7 } from './idempotency';
import type { HeaderInput } from './redact';
import { executeWithRetry } from './retry';
import { SERVICE_ACCOUNT_TOKEN_HEADER } from './service-account-token';
import { Telemetry } from './telemetry';
import type { HttpCall } from './telemetry';
import type { QueryValue } from './url';
import { buildUrl } from './url';
import { resolveSdkVersion } from './version';

/**
 * This package's identity, echoed in the `User-Agent` header as
 * `arcaai/vox-node/<version>`. `SDK_VERSION` is DERIVED from
 * `package.json#version` — at build time by `tsup.config.ts`'s `define`, and from
 * the manifest itself when the source runs unbuilt (tests). See
 * `core/version.ts`: it was a hand-maintained literal, and it drifted on the very
 * first bump.
 */
const SDK_USER_AGENT_NAME = 'arcaai/vox-node';
const SDK_VERSION = resolveSdkVersion();

/**
 * The default `User-Agent` value. Exported so a test can assert the derivation is
 * actually wired — a missing `define` and a missing manifest are both silent
 * until someone is trying to correlate SDK versions in gateway logs during an
 * incident.
 */
export const SDK_USER_AGENT = `${SDK_USER_AGENT_NAME}/${SDK_VERSION}`;

const DEFAULT_TIMEOUT_MS = 60_000;

/** Construction-time configuration for a {@link Transport} instance. */
export interface TransportConfig {
  /** e.g. `http://localhost:8868`. Joined with each request's `path` via `core/url.ts#buildUrl`. */
  baseUrl: string;
  /** Sent as `X-API-Key` on every request, when set. */
  apiKey?: string;
  /**
   * When set, called on every request to obtain a bearer token, sent as
   * `Authorization: Bearer <token>`. May be async (e.g. a rotating-token
   * provider). A falsy return omits the header for that request.
   */
  getToken?: () => string | undefined | Promise<string | undefined>;
  /**
   * When set, called on every request to obtain a service-account token, sent
   * as `X-Service-Account-Token` (`core/service-account-token.ts`). May be
   * async; a falsy return omits the header for that request.
   *
   * DELIBERATELY a second hook rather than a reuse of {@link getToken}, even
   * though the shapes are identical. `getToken` means one specific thing on
   * the wire — `Authorization: Bearer`, which the gateway reads as a USER JWT
   * and tries to verify as one. A service-account token is opaque and belongs
   * to a different credential class, and `UnifiedAuthGuard` selects its branch
   * on WHICH HEADER arrived. Collapsing the two into one hook plus a header
   * parameter would make "which credential class am I?" a configuration value
   * that a call site can get wrong — and a guard that resolves the wrong class
   * is an authentication bypass, which is precisely why the gateway gave the
   * third class its own header. Two hooks, two headers, no decision to make.
   *
   * The gateway also refuses a request presenting two credential classes at
   * once, so this is never set alongside {@link apiKey}; `HopeClient` enforces
   * that at construction.
   */
  getServiceAccountToken?: () => string | undefined | Promise<string | undefined>;
  /** Sent as `X-Tenant-Id` on every request, when set (super-admin API keys only — see `.claude/rules/13-nextjs-apps.md`). Never set alongside {@link getServiceAccountToken}: a service-account token carries its working tenant, bound at exchange. */
  tenantId?: string;
  /** Default per-request timeout in ms. Default `60_000`. */
  timeoutMs?: number;
  /** Default `maxRetries` passed to `executeWithRetry`. Default `2` (retry.ts's own default). */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Injectable for tests; defaults to the global `fetch`. Never hit the real network from a unit test. */
  fetch?: typeof fetch;
  /**
   * The `fetch` for requests to hosts that are NOT the gateway — a signed result URL (TASK-1039).
   * Defaults to {@link fetch}. `HopeClient` sets it to the RAW implementation: {@link fetch} may be
   * the service-account wrapper, whose 401 recovery (re-exchange the token, retry) is a gateway
   * concern and has no business running against an object-storage host.
   */
  rawFetch?: typeof fetch;
  /** Overrides the computed `arcaai/vox-node/<version>` User-Agent value. */
  userAgent?: string;
  /** Injectable RNG for `executeWithRetry`'s backoff jitter. Defaults to `Math.random`. */
  random?: () => number;
  /** Injectable sleep for `executeWithRetry`'s backoff wait. Defaults to a real `setTimeout`-based sleep. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Spans, `traceparent`, logger and hooks for every call (TASK-1071, `core/telemetry.ts`).
   * `HopeClient` passes one shared instance; omitted → a silent default that still traces when the
   * host has registered an OpenTelemetry SDK.
   */
  telemetry?: Telemetry;
}

/** The header the gateway reads (and echoes) as the request id — `apps/api/src/request-id.ts`. */
const REQUEST_ID_HEADER = 'X-Request-Id';

let defaultTelemetry: Telemetry | undefined;

/** Per-call request options. */
export interface TransportRequestOptions {
  /** Default `'GET'`. */
  method?: string;
  /** Gateway-relative path, joined via `core/url.ts#buildUrl` (leading slash optional). */
  path: string;
  query?: Record<string, QueryValue>;
  /**
   * JSON-serialized as the request body when present; also sets `Content-Type: application/json`.
   * A `FormData` body is sent as-is with NO content type, so the runtime writes the multipart boundary (TASK-865).
   */
  body?: unknown;
  /** Merged on top of the default headers — set here to override a default (e.g. a streaming request's `Accept`). */
  headers?: HeaderInput;
  /** Composed with the per-request timeout via `AbortSignal.any`. */
  signal?: AbortSignal;
  /** Overrides `TransportConfig.timeoutMs` for this call. */
  timeoutMs?: number;
  /** Overrides `TransportConfig.maxRetries` for this call. */
  maxRetries?: number;
  /**
   * Set when the caller supplied an idempotency key for this request — the
   * ONLY condition under which a non-idempotent `POST` is retried
   * (`core/retry.ts#shouldRetry`). This flag does not itself send anything;
   * HOPE's idempotency key is a BODY field the resources layer includes in
   * `body`, not a header.
   */
  hasIdempotencyKey?: boolean;
  /**
   * Statuses this request must never retry, overriding the general rules —
   * see `core/retry.ts#ShouldRetryInput.nonRetryableStatuses`. Used by
   * `mode=blocking` workflow runs, whose 504 is a deterministic ceiling
   * rather than a transient failure.
   */
  nonRetryableStatuses?: ReadonlySet<number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function buildHeaders(config: TransportConfig, options: TransportRequestOptions, requestId: string): Promise<Headers> {
  const headers = new Headers();
  headers.set('User-Agent', config.userAgent ?? SDK_USER_AGENT);
  headers.set(REQUEST_ID_HEADER, requestId);
  if (options.body !== undefined && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  if (config.apiKey) headers.set('X-API-Key', config.apiKey);
  if (config.getToken) {
    const token = await config.getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  if (config.getServiceAccountToken) {
    const serviceAccountToken = await config.getServiceAccountToken();
    if (serviceAccountToken) headers.set(SERVICE_ACCOUNT_TOKEN_HEADER, serviceAccountToken);
  }
  if (config.tenantId) headers.set('X-Tenant-Id', config.tenantId);
  if (options.headers) {
    const extra = options.headers instanceof Headers ? options.headers : new Headers(options.headers);
    for (const [key, value] of extra.entries()) headers.set(key, value);
  }
  return headers;
}

function composeSignal(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return callerSignal ? AbortSignal.any([timeoutSignal, callerSignal]) : timeoutSignal;
}

/** Read the response body as JSON, tolerating an empty or non-JSON body (returns `undefined`). */
async function parseJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * `fetch` wrapper for the HOPE gateway. One instance is constructed with the
 * connection-level config (base URL, credentials, defaults); each call to
 * {@link Transport.request}/{@link Transport.stream} supplies the per-request
 * specifics.
 */
export class Transport {
  private readonly config: TransportConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly telemetry: Telemetry;

  constructor(config: TransportConfig) {
    this.config = config;
    this.fetchImpl = config.fetch ?? fetch;
    this.telemetry = config.telemetry ?? (defaultTelemetry ??= new Telemetry());
  }

  /**
   * The configured gateway origin, verbatim.
   *
   * Exposed for the ONE thing `request`/`stream` cannot do: a WebSocket is not a `fetch`, so
   * the run-socket lane (`core/socket.ts`) has to build its own absolute URL. Read-only, and
   * NOT a general escape hatch — a resource that needs an HTTP call has {@link request}.
   */
  get baseUrl(): string {
    return this.config.baseUrl;
  }

  /**
   * The integrator's EXPLICIT client-level `timeoutMs`, or `undefined` when none was given.
   *
   * Resources that front a known-long synchronous route (a pre-summary over several case notes
   * runs 45–70 s on a small local model) use this to decide precedence: a per-call `timeoutMs`,
   * then this explicit client value, then the route's own floor — never the transport's 60 s
   * default, which is sized for reads and writes, not for a generation.
   */
  get defaultTimeoutMs(): number | undefined {
    return this.config.timeoutMs;
  }

  /**
   * `fetch` a URL that is NOT the gateway — no credentials, no retry, no error mapping.
   *
   * For ONE caller: the signed object-storage URL a large run result is served from. It carries its
   * own authorisation in the query string, and must never receive this client's `X-API-Key`,
   * bearer or service-account token.
   */
  async fetchExternal(url: string, init: { signal?: AbortSignal } = {}): Promise<Response> {
    const impl = this.config.rawFetch ?? this.fetchImpl;
    return impl(url, { method: 'GET', signal: init.signal });
  }

  /**
   * Perform one HTTP attempt (no retry) and return the raw `Response` plus the attempt's telemetry
   * handle, which the caller ENDS once it knows the outcome (an error response is only an error
   * after its body was read). Throws {@link APIConnectionError}/{@link APITimeoutError} on a
   * connect-phase or timeout failure, carrying the call's request id.
   */
  private async performAttempt(options: TransportRequestOptions, call: HttpCall, attemptNumber: number) {
    const url = buildUrl(this.config.baseUrl, options.path, { query: options.query });
    const headers = await buildHeaders(this.config, options, call.requestId);
    const signal = composeSignal(options.timeoutMs ?? this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal);

    const init: RequestInit = { method: call.method, headers, signal };
    if (options.body !== undefined) init.body = options.body instanceof FormData ? options.body : JSON.stringify(options.body);

    const attempt = this.telemetry.startAttempt(call, attemptNumber);
    attempt.inject(headers);
    const startedAt = performance.now();
    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch (err) {
      const failure = mapFetchError(err, options, call.requestId);
      attempt.end(failure);
      throw failure;
    }
    attempt.responded(response.status, performance.now() - startedAt);
    return { response, attempt };
  }

  /** Mint (or adopt the caller's) request id and describe the call for telemetry. */
  private describeCall(options: TransportRequestOptions): HttpCall {
    const callerRequestId = options.headers ? new Headers(options.headers).get(REQUEST_ID_HEADER) : null;
    return this.telemetry.describeCall({
      method: (options.method ?? 'GET').toUpperCase(),
      path: options.path,
      baseUrl: this.config.baseUrl,
      requestId: callerRequestId ?? generateUuidV7(),
    });
  }

  /**
   * One logical call: a request id shared by every attempt, `handle` applied to each response,
   * retries per `core/retry.ts`, and the hooks/spans around all of it.
   */
  private async runCall<T>(options: TransportRequestOptions, handle: (response: Response, call: HttpCall) => Promise<T>): Promise<T> {
    if (!this.telemetry.loaded) await this.telemetry.ready;
    const call = this.describeCall(options);
    try {
      return await executeWithRetry(
        async (attemptNumber) => {
          const { response, attempt } = await this.performAttempt(options, call, attemptNumber);
          try {
            const result = await handle(response, call);
            attempt.end();
            return result;
          } catch (err) {
            attempt.end(err);
            throw err;
          }
        },
        { ...this.retryOptions(options), onRetry: ({ error }) => this.telemetry.retrying(call, error) },
      );
    } catch (err) {
      this.telemetry.failed(call, err);
      throw err;
    }
  }

  private retryOptions(options: TransportRequestOptions) {
    return {
      method: options.method ?? 'GET',
      hasIdempotencyKey: options.hasIdempotencyKey,
      maxRetries: options.maxRetries ?? this.config.maxRetries,
      nonRetryableStatuses: options.nonRetryableStatuses,
      baseDelayMs: this.config.baseDelayMs,
      maxDelayMs: this.config.maxDelayMs,
      random: this.config.random,
      sleep: this.config.sleep,
    };
  }

  /**
   * Perform a request and return the parsed JSON response body. Throws the
   * matching {@link HopeAPIError} subclass (via `core/errors.ts#fromResponse`)
   * for a non-2xx response, after retrying per `core/retry.ts`.
   */
  async request<T = unknown>(options: TransportRequestOptions): Promise<T> {
    return this.runCall(options, async (response, call) => {
      const body = await parseJsonBody(response);
      if (!response.ok) {
        throw fromResponse(response, body, { fallbackRequestId: call.requestId });
      }
      return body as T;
    });
  }

  /**
   * Perform a request and return the raw `Response` WITHOUT consuming its
   * body — for SSE endpoints, whose body `core/sse.ts` reads directly. Still
   * applies retry and throws the typed error for a non-2xx response (the
   * body is read once, to build the error, only in that failure path).
   */
  async stream(options: TransportRequestOptions): Promise<Response> {
    return this.runCall(options, async (response, call) => {
      if (!response.ok) {
        const body = await parseJsonBody(response);
        throw fromResponse(response, body, { fallbackRequestId: call.requestId });
      }
      return response;
    });
  }
}

/** Map a `fetch` rejection: a timeout, the caller's own abort (re-thrown as-is), or a connection failure. */
function mapFetchError(err: unknown, options: TransportRequestOptions, requestId: string): unknown {
  const name = isRecord(err) && typeof err.name === 'string' ? err.name : undefined;
  if (name === 'TimeoutError') {
    return new APITimeoutError({ cause: err, requestId });
  }
  if (name === 'AbortError' && options.signal?.aborted) {
    // The CALLER's own signal fired — not a connection failure, and not
    // retryable; let the caller's abort reason propagate as-is.
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  return new APIConnectionError({ message, cause: err, requestId });
}
