/**
 * @arcaai/vox - AgenticClient
 *
 * Unified HTTP client for backend communication with comprehensive logging.
 */

import type { ApiConfig } from '../types';
import { AgenticError } from '../types';
import { AdminPlaneRefusedError, DEFAULT_TIMEOUT, isAdminPlanePath } from './constants';
import type { ISDKLogger } from './logger';
import { generateSpanId } from './logger';
import { injectActiveContext, loadOtelApi, loadedOtelApi, startCall, uuidv7, type CallTrace } from './telemetry';
import { classifyHttpError } from '../utils/errorUtils';
import { buildHttpError } from './guardrail';
import { SPEECH_ENDPOINTS } from './constants';

/**
 * Module-level WeakMap holding the admin JWT during impersonation.
 *
 * Keeping the token outside any AgenticClient instance field
 * (and outside the Zustand store) guarantees it cannot leak via:
 *   - `Object.keys(client)` / `Object.getOwnPropertyNames(client)`
 *   - `JSON.stringify(client)` (no enumerable property exists)
 *   - DevTools "expand object" view (the WeakMap entry is not shown on the
 *     instance)
 *   - Structured-clone messages over `BroadcastChannel` / `postMessage`
 *   - Zustand store snapshots, persisted storage, Highlight session replays
 *
 * The token is removed when `stopImpersonation()` is called, when the client
 * is garbage-collected (WeakMap semantics), or when `clearImpersonation()`
 * (test hook) is invoked.
 */
const impersonationTokens = new WeakMap<AgenticClient, string>();

/**
 * Module-level WeakMap holding the session refresh token in memory.
 *
 * The auto-refresh handler (wired by `AgenticProvider`) needs the
 * refresh token to mint a new access token on a 401. The backend
 * `/auth/refresh` is BODY-based (`{ refreshToken }`), so the SDK must hold the
 * token client-side. We mirror the impersonation-token discipline above and
 * keep it in a module-level WeakMap keyed by `this` — NOT an instance field,
 * the Zustand store, or localStorage — so it cannot leak via `Object.keys`,
 * `JSON.stringify`, DevTools, BroadcastChannel structured clone, or persisted
 * snapshots. Captured from the login response and rotated on every refresh.
 */
const refreshTokens = new WeakMap<AgenticClient, string>();

/**
 * The request id the gateway actually used, from its `X-Request-Id` response header (CORS-exposed);
 * the id this client minted when the header is absent. Tolerates response doubles without headers.
 */
function echoedRequestId(response: Response, minted: string): string {
  const echoed = typeof response.headers?.get === 'function' ? response.headers.get('x-request-id') : null;
  return echoed || minted;
}

/**
 * HTTP client for ARCAAI API communication.
 */
export class AgenticClient {
  private baseUrl: string;
  private wsUrl?: string;
  private accessToken?: string;
  private apiKey?: string;
  private tenantId?: string;
  private timeout: number;
  private logger?: ISDKLogger;
  /** `false` when the host already instruments `fetch` — only the logical span is emitted. */
  private instrumentHttp: boolean;

  private rateLimitConfig?: { maxRequests: number; windowMs: number };
  private requestTimestamps: number[] = [];
  /**
   * Hard cap on `requestTimestamps` so a long-
   * running tab that never trips the rate limit cannot grow this array
   * unbounded. We keep at most this many recent timestamps; the rate
   * limiter still filters by window for correctness.
   */
  private static readonly MAX_REQUEST_TIMESTAMPS = 1024;
  private onUnauthorizedHandler?: () => Promise<boolean>;
  private inflightRefresh: Promise<boolean> | null = null;

  constructor(config: ApiConfig, logger?: ISDKLogger) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.wsUrl = config.wsUrl?.replace(/\/$/, '') || undefined;
    this.accessToken = config.accessToken;
    this.apiKey = config.apiKey;
    this.tenantId = config.tenantId;
    this.timeout = config.timeout ?? DEFAULT_TIMEOUT;
    this.logger = logger;
    this.rateLimitConfig = config.rateLimit;
    this.instrumentHttp = config.telemetry?.instrumentHttp !== false;
    // Start the lazy optional-peer import now, so the first request rarely has to wait for it.
    void loadOtelApi();

    this.logger?.debug('AgenticClient initialized', {
      operation: 'constructor',
      component: 'AgenticClient',
      attributes: {
        baseUrl: this.baseUrl,
        hasTenantId: !!this.tenantId,
        timeout: this.timeout,
      },
    });
  }

  private checkRateLimit(): void {
    if (!this.rateLimitConfig) return;

    const now = Date.now();
    const { maxRequests, windowMs } = this.rateLimitConfig;

    this.requestTimestamps = this.requestTimestamps.filter((ts) => now - ts < windowMs);

    // Also bound the array size so even an
    // adversarial / mis-configured window can't grow it unbounded.
    if (this.requestTimestamps.length > AgenticClient.MAX_REQUEST_TIMESTAMPS) {
      this.requestTimestamps = this.requestTimestamps.slice(-AgenticClient.MAX_REQUEST_TIMESTAMPS);
    }

    if (this.requestTimestamps.length >= maxRequests) {
      throw new AgenticError('RATE_LIMITED', 'Client-side rate limit exceeded', {
        context: { maxRequests, windowMs, currentCount: this.requestTimestamps.length },
      });
    }

    this.requestTimestamps.push(now);
  }

  /**
   * Endpoints whose 401 must NOT trigger an
   * automatic refresh. These either ARE the auth flow (login, refresh,
   * stream-ticket, impersonate) or would loop forever if we retried.
   */
  private static readonly REFRESH_SKIP_ENDPOINTS: readonly string[] = ['/auth/refresh', '/auth/login', '/auth/stream-ticket', '/auth/impersonate'];

  private static shouldSkipRefresh(endpoint: string): boolean {
    return AgenticClient.REFRESH_SKIP_ENDPOINTS.some((skip) => endpoint.includes(skip));
  }

  private static validateBody(body: unknown): void {
    if (body === undefined || body === null) return;
    if (typeof body === 'function' || typeof body === 'symbol') {
      throw new AgenticError('VALIDATION_ERROR', `Request body cannot be a ${typeof body}`);
    }
  }

  private static readonly AUTH_REFRESH_ENDPOINT = '/auth/refresh';

  /**
   * Make an HTTP request with comprehensive logging — body-only variant.
   *
   * Thin wrapper around `requestWithMeta` that discards response headers.
   * Used by `get`/`post`/`patch`/`put`/`delete`. Callers that need the
   * response headers (e.g. RFC 7232 `ETag` for OCC) should use
   * `requestWithMeta` directly or the public
   * `getWithEtag` helper.
   */
  private async request<T>(
    method: string,
    endpoint: string,
    body?: unknown,
    options?: RequestInit,
    externalSignal?: AbortSignal,
    isRetry = false,
  ): Promise<T> {
    const { body: parsed } = await this.requestWithMeta<T>(method, endpoint, body, options, externalSignal, isRetry);
    return parsed;
  }

  /**
   * Make an HTTP request and expose response headers + status alongside
   * the parsed body.
   *
   * Identical to the legacy `request<T>` in every behavioral respect
   * (auth, retry, rate-limit, tracing); the ONLY difference is the
   * return type. Refactor was preferred over a `request` overload to
   * keep the existing call sites' types stable.
   */
  private async requestWithMeta<T>(
    method: string,
    endpoint: string,
    body?: unknown,
    options?: RequestInit,
    externalSignal?: AbortSignal,
    isRetry = false,
  ): Promise<{ body: T; headers: Headers; status: number }> {
    // One logical call = one UUIDv7 request id and one logical span, shared by every retry
    // (TASK-1071). The API is awaited only while its lazy import is still pending.
    const requestId = uuidv7();
    const resolved = loadedOtelApi();
    const api = resolved === undefined ? await loadOtelApi() : resolved;
    const call = startCall(api, { method, endpoint, baseUrl: this.baseUrl, requestId, instrumentHttp: this.instrumentHttp });
    try {
      const result = await this.attemptRequest<T>(method, endpoint, body, options, externalSignal, isRetry, requestId, call);
      call.end({ status: result.status });
      return result;
    } catch (error) {
      const context = (error as AgenticError | undefined)?.context;
      call.end({
        status: typeof context?.status === 'number' ? context.status : undefined,
        code: typeof context?.code === 'string' ? context.code : (error as AgenticError | undefined)?.code,
        error,
      });
      throw error;
    }
  }

  /** One HTTP attempt of {@link requestWithMeta}; the 401 → refresh retry re-enters here. */
  private async attemptRequest<T>(
    method: string,
    endpoint: string,
    body: unknown,
    options: RequestInit | undefined,
    externalSignal: AbortSignal | undefined,
    isRetry: boolean,
    requestId: string,
    call: CallTrace,
  ): Promise<{ body: T; headers: Headers; status: number }> {
    this.checkRateLimit();
    AgenticClient.validateBody(body);

    const spanId = generateSpanId();
    const startTime = performance.now();
    const url = `${this.baseUrl}${endpoint}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    // Build headers with trace context
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Request-ID': requestId,
      ...((options?.headers as Record<string, string>) || {}),
    };

    // Admin-plane routes use the admin's own JWT during
    // impersonation; user-plane routes keep the active token.
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }

    // Correlation id (logger-scoped) and W3C trace context (OTel propagator). TASK-1071: the
    // `traceparent` comes ONLY from `propagation.inject` on this attempt's span — without a
    // host-registered API none is sent, rather than one for a trace nobody started.
    const correlationId = this.logger?.getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-ID'] = correlationId;
    }

    let serializedBody: string | undefined;
    if (body !== undefined && body !== null) {
      try {
        serializedBody = JSON.stringify(body);
      } catch (err) {
        clearTimeout(timeoutId);
        throw new AgenticError('VALIDATION_ERROR', 'Request body is not JSON-serializable', {
          cause: err as Error,
          context: { endpoint, method },
        });
      }
    }

    // The attempt span starts only once the request is certain to go out (a body that cannot be
    // serialised above never leaves an un-ended span behind).
    const attempt = call.attempt();
    attempt.inject(headers);

    // Log request start
    this.logger?.debug(`HTTP ${method} ${endpoint}`, {
      operation: 'httpRequest',
      component: 'AgenticClient',
      requestId,
      http: {
        method,
        url: endpoint,
        requestSize: serializedBody?.length ?? 0,
      },
      attributes: {
        fullUrl: url,
        hasBody: !!body,
        spanId,
      },
    });

    try {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Strip fetch overrides; method/headers/body/signal come from outer scope.
      const { signal: _s, headers: _h, body: _b, method: _m, ...safeOptions } = options ?? {};
      let response: Response;
      try {
        response = await attempt.run(() =>
          fetch(url, {
            method,
            headers,
            body: serializedBody,
            signal: controller.signal,
            ...safeOptions,
          }),
        );
      } catch (fetchError) {
        attempt.end({ error: fetchError });
        throw fetchError;
      }

      clearTimeout(timeoutId);
      const durationMs = Math.round(performance.now() - startTime);
      // The gateway echoes the id it actually used (it adopts ours when well-formed).
      const gatewayRequestId = echoedRequestId(response, requestId);

      // Log response
      this.logger?.http(`HTTP ${method} ${endpoint} ${response.status}`, {
        operation: 'httpResponse',
        component: 'AgenticClient',
        requestId,
        durationMs,
        success: response.ok,
        http: {
          method,
          url: endpoint,
          statusCode: response.status,
          responseTimeMs: durationMs,
        },
        attributes: {
          spanId,
          contentType: response.headers.get('content-type'),
        },
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const errorCode = classifyHttpError(response.status);
        const errorMessage = errorData.message || `HTTP ${response.status}: ${response.statusText}`;
        attempt.end({ status: response.status, code: typeof errorData?.code === 'string' ? errorData.code : errorCode });

        this.logger?.error(`API request failed: ${errorMessage}`, {
          operation: 'httpRequest',
          component: 'AgenticClient',
          requestId,
          durationMs,
          success: false,
          http: {
            method,
            url: endpoint,
            statusCode: response.status,
            responseTimeMs: durationMs,
          },
          error: {
            code: errorCode,
            name: 'AgenticError',
            httpStatus: response.status,
            endpoint,
          },
          attributes: {
            spanId,
            errorData,
          },
        });

        // Broaden the 401 skip-list so we don't
        // attempt a refresh for endpoints that ARE part of the auth flow.
        if (response.status === 401 && !isRetry && this.onUnauthorizedHandler && !AgenticClient.shouldSkipRefresh(endpoint)) {
          try {
            const refreshed = await this.deduplicatedRefresh();
            if (refreshed) {
              return this.attemptRequest<T>(method, endpoint, body, options, externalSignal, true, requestId, call);
            }
          } catch {
            // Refresh failed — fall through to throw the original 401
          }
        }

        // Enrich the AgenticError context with
        // OCC metadata when the server returns a 412 Precondition Failed.
        // The body shape is `{ code, message, metadata: { expectedVersion,
        // currentVersion } }`; we lift `currentVersion` into the error
        // context so `useGlobalSettings.update` can build a
        // `ConfigConflictError` without re-parsing the JSON.
        const errorContext: Record<string, unknown> = { status: response.status, endpoint, requestId: gatewayRequestId };
        if (response.status === 412 && errorData?.metadata?.currentVersion !== undefined) {
          errorContext.currentVersion = errorData.metadata.currentVersion;
        }
        // The gateway's machine-readable `code` (e.g. `ASR_AGENT_DIARIZATION_DISABLED`) is the
        // only thing that tells one 409 from another; `errorCode` above is a status bucket.
        if (typeof errorData?.code === 'string') {
          errorContext.code = errorData.code;
        }
        // The house `{ message, code, problems? }` shape carries one human-readable
        // string per validation failure — e.g. the unmet requirements of a 400
        // `WORKFLOW_CONTEXT_INCOMPATIBLE` refusal on `open()`. Lifted beside `code` so a caller
        // reads `error.context.problems` without re-parsing the response body.
        if (Array.isArray(errorData?.problems)) {
          const problems = errorData.problems.filter((p: unknown): p is string => typeof p === 'string');
          if (problems.length > 0) errorContext.problems = problems;
        }
        // A throttled or unavailable route says when to come back; callers that retry honour it.
        const retryAfter = response.headers.get('retry-after');
        if (retryAfter) errorContext.retryAfter = retryAfter;
        throw buildHttpError(response.status, errorCode, errorMessage, errorContext, errorData);
      }

      attempt.end({ status: response.status });

      // Handle 204 No Content
      if (response.status === 204) {
        return { body: undefined as T, headers: response.headers, status: response.status };
      }

      const parsed = (await response.json()) as T;
      return { body: parsed, headers: response.headers, status: response.status };
    } catch (error) {
      clearTimeout(timeoutId);
      const durationMs = Math.round(performance.now() - startTime);

      if (error instanceof AgenticError) {
        throw error;
      }

      if (error instanceof Error && error.name === 'AbortError') {
        this.logger?.error('Request timeout', {
          operation: 'httpRequest',
          component: 'AgenticClient',
          requestId,
          durationMs,
          success: false,
          http: {
            method,
            url: endpoint,
            responseTimeMs: durationMs,
          },
          error: {
            code: 'NETWORK_ERROR',
            name: 'TimeoutError',
            endpoint,
          },
          attributes: {
            spanId,
            timeout: this.timeout,
          },
        });

        throw new AgenticError('NETWORK_ERROR', 'Request timeout', {
          cause: error,
          context: { timeout: this.timeout, endpoint, requestId },
        });
      }

      if (error instanceof TypeError) {
        this.logger?.error('Network error', {
          operation: 'httpRequest',
          component: 'AgenticClient',
          requestId,
          durationMs,
          success: false,
          http: {
            method,
            url: endpoint,
            responseTimeMs: durationMs,
          },
          error: {
            code: 'NETWORK_ERROR',
            name: 'NetworkError',
            endpoint,
          },
          attributes: {
            spanId,
            errorMessage: error.message,
          },
        });

        throw new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
          cause: error as Error,
          context: { endpoint, requestId },
        });
      }

      this.logger?.error('Unexpected error during HTTP request', {
        operation: 'httpRequest',
        component: 'AgenticClient',
        requestId,
        durationMs,
        success: false,
        http: {
          method,
          url: endpoint,
          responseTimeMs: durationMs,
        },
        error: error as Error,
        attributes: {
          spanId,
        },
      });

      throw new AgenticError('UNKNOWN_ERROR', 'An unexpected error occurred', {
        cause: error as Error,
        context: { endpoint, requestId },
      });
    }
  }

  /**
   * GET request
   */
  async get<T>(endpoint: string, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('GET', endpoint, undefined, undefined, options?.signal);
  }

  /**
   * POST request
   */
  async post<T>(endpoint: string, body?: unknown, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('POST', endpoint, body, undefined, options?.signal);
  }

  /**
   * PATCH request
   */
  async patch<T>(endpoint: string, body?: unknown, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('PATCH', endpoint, body, undefined, options?.signal);
  }

  /**
   * POST request with caller-supplied extra headers.
   *
   * Mirrors `patchWithIfMatch` (same one-off-header shape, same thin wrapper
   * around `request`): used by `useArcaSession.addContext` to send
   * `X-Context-Schema-Version` — the `ConsultationContextSchemaVersion` id the
   * session pinned at `AgenticProvider` mount — so the server validates the
   * payload against the version this client actually built against.
   */
  async postWithHeaders<T>(endpoint: string, body: unknown, headers: Record<string, string>, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('POST', endpoint, body, { headers }, options?.signal);
  }

  /**
   * An authenticated request whose RESPONSE is handed back unread (TASK-1039).
   *
   * Every other method here parses JSON, which is wrong for two reads the run plane makes:
   * a long-lived `text/event-stream` (agent runs — the gateway mints no run-scoped ticket for
   * them, and `EventSource` cannot set the `Authorization` / `X-API-Key` headers a `fetch` can),
   * and the run RESULT route, whose `X-Hope-Result-Kind` header decides how its body is read and
   * which answers `204` for "nothing delivered".
   *
   * Carries the same credentials as the rest of the client, and the same single 401 refresh.
   * There is deliberately NO request timeout: a stream is meant to stay open, and the caller owns
   * its lifetime through `signal`. A non-2xx throws an {@link AgenticError} whose `context` keeps
   * the HTTP `status` and the gateway's machine-readable `code`.
   */
  async requestRaw(
    endpoint: string,
    options: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
    isRetry = false,
    /** The retry reuses the logical call's request id (TASK-1071). */
    retryRequestId?: string,
  ): Promise<Response> {
    this.checkRateLimit();
    const method = options.method ?? 'GET';
    const requestId = retryRequestId ?? uuidv7();
    const headers: Record<string, string> = { 'X-Request-ID': requestId, ...(options.headers ?? {}) };

    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    if (this.tenantId) headers['X-Tenant-ID'] = this.tenantId;
    injectActiveContext(headers);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, { method, headers, signal: options.signal });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
        cause: error as Error,
        context: { endpoint, requestId },
      });
    }

    if (response.ok) return response;

    if (response.status === 401 && !isRetry && this.onUnauthorizedHandler && !AgenticClient.shouldSkipRefresh(endpoint)) {
      try {
        if (await this.deduplicatedRefresh()) return this.requestRaw(endpoint, options, true, requestId);
      } catch {
        // Refresh failed — fall through to throw the original 401.
      }
    }

    const errorData = await response.json().catch(() => ({}));
    throw buildHttpError(
      response.status,
      classifyHttpError(response.status),
      errorData?.message || `HTTP ${response.status}: ${response.statusText}`,
      {
        status: response.status,
        endpoint,
        requestId: echoedRequestId(response, requestId),
        ...(typeof errorData?.code === 'string' ? { code: errorData.code } : {}),
      },
      errorData,
    );
  }

  /**
   * Ship one OTLP/HTTP JSON payload to the gateway's telemetry ingest
   * (`POST {baseUrl}/telemetry/v1/{logs|traces}`, TASK-1071 OD-2c) with this client's credentials.
   *
   * Deliberately bare: no logging (a log flush that logs would feed itself), no spans, no rate
   * limit, no 401 refresh — telemetry is best-effort and must never compete with real calls.
   * `keepalive` lets a flush on page hide survive the unload. Rejects on a non-2xx so the
   * transport keeps its buffer.
   */
  async sendTelemetry(signal: 'logs' | 'traces', body: string): Promise<void> {
    const endpoint = `/telemetry/v1/${signal}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Request-ID': uuidv7() };
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
    if (this.apiKey) headers['X-API-Key'] = this.apiKey;
    if (this.tenantId) headers['X-Tenant-ID'] = this.tenantId;
    const response = await fetch(`${this.baseUrl}${endpoint}`, { method: 'POST', headers, body, keepalive: true });
    if (!response.ok) {
      throw new AgenticError(classifyHttpError(response.status), `Telemetry ingest refused: HTTP ${response.status}`, {
        context: { status: response.status, endpoint },
      });
    }
  }

  /**
   * GET request that returns the parsed body PLUS the `ETag` response
   * header.
   *
   * The server (D.1) renders `ETag: "<n>"` from any response that carries
   * a positive-integer `version`. SDK callers stash this token and replay
   * it as `If-Match` on the corresponding `PATCH` via `patchWithIfMatch`.
   *
   * @returns `{ body, etag }` — `etag` is `undefined` when the response
   *   has no `ETag` header (collections, non-versioned resources). In
   *   that case OCC is not available for this endpoint and callers
   *   should fall back to the body-field `expectedVersion`.
   */
  async getWithEtag<T>(endpoint: string, options?: { signal?: AbortSignal }): Promise<{ body: T; etag: string | undefined }> {
    const { body, headers } = await this.requestWithMeta<T>('GET', endpoint, undefined, undefined, options?.signal);
    return { body, etag: headers.get('etag') ?? undefined };
  }

  /**
   * GET a `text/csv` (or any text) body WITHOUT JSON parsing.
   *
   * The standard `get`/`request` path always calls `response.json()`, which
   * corrupts a CSV export. This bespoke fetch (mirroring `postFormData`'s
   * manual-fetch pattern) carries the same auth + correlation headers, asks
   * for `text/csv`, and returns the raw text so the caller can Blob-download
   * it. Deliberately small: no 401-refresh retry — a CSV export is a
   * foreground admin action the operator can simply repeat after re-auth.
   */
  async getCsv(endpoint: string, options?: { signal?: AbortSignal }): Promise<string> {
    this.checkRateLimit();

    const requestId = uuidv7();
    const url = `${this.baseUrl}${endpoint}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);
    if (options?.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    const headers: Record<string, string> = {
      'X-Request-ID': requestId,
      Accept: 'text/csv',
    };
    // Admin-plane routes use the admin's own JWT during
    // impersonation; user-plane routes keep the active token.
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }
    const correlationId = this.logger?.getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-ID'] = correlationId;
    }

    try {
      const response = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorCode = classifyHttpError(response.status);
        throw new AgenticError(errorCode, `HTTP ${response.status}: ${response.statusText}`, {
          context: { status: response.status, endpoint, requestId },
        });
      }

      return await response.text();
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof AgenticError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AgenticError('NETWORK_ERROR', 'Request timeout', {
          cause: error,
          context: { timeout: this.timeout, endpoint, requestId },
        });
      }
      if (error instanceof TypeError) {
        throw new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
          cause: error,
          context: { endpoint, requestId },
        });
      }
      throw new AgenticError('UNKNOWN_ERROR', 'An unexpected error occurred', {
        cause: error as Error,
        context: { endpoint, requestId },
      });
    }
  }

  /**
   * GET a BINARY body (e.g. `xlsx`, `pdf`) as a `Blob` WITHOUT
   * JSON parsing. Mirrors {@link getCsv} (same auth + correlation headers,
   * manual fetch, no 401-refresh retry — a foreground export the operator can
   * repeat after re-auth) but returns the raw bytes so the caller can trigger a
   * file download. A wildcard `Accept` header lets the server pick the
   * content-type from the `?format=` query.
   */
  /**
   * POST text to the gateway TTS proxy (`/api/v1/speech/synthesize`)
   * and return the raw streaming `Response` so the caller can pump audio chunks
   * into the Web Audio ring buffer as they arrive (rather than buffering the
   * whole body). Mirrors `getBlob`'s manual-fetch auth/timeout handling; no
   * 401-refresh retry (a foreground action the caller can simply repeat).
   */
  async synthesizeSpeech(
    input: string,
    options: { voice: string; response_format?: 'pcm' | 'wav' | 'mp3'; speed?: number; stream_format?: 'audio' | 'sse' },
    reqOptions?: { signal?: AbortSignal },
  ): Promise<Response> {
    this.checkRateLimit();

    const requestId = uuidv7();
    const endpoint = SPEECH_ENDPOINTS.SYNTHESIZE();
    const url = `${this.baseUrl}${endpoint}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);
    if (reqOptions?.signal) {
      if (reqOptions.signal.aborted) {
        controller.abort();
      } else {
        reqOptions.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    const headers: Record<string, string> = {
      'X-Request-ID': requestId,
      'Content-Type': 'application/json',
      Accept: 'application/octet-stream, text/event-stream',
    };
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }
    const correlationId = this.logger?.getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-ID'] = correlationId;
    }

    const body = JSON.stringify({
      input,
      voice: options.voice,
      response_format: options.response_format ?? 'pcm',
      speed: options.speed,
      stream_format: options.stream_format ?? 'audio',
    });

    try {
      const response = await fetch(url, { method: 'POST', headers, body, signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorCode = classifyHttpError(response.status);
        throw new AgenticError(errorCode, `HTTP ${response.status}: ${response.statusText}`, {
          context: { status: response.status, endpoint, requestId },
        });
      }

      return response;
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof AgenticError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AgenticError('NETWORK_ERROR', 'Request timeout', {
          cause: error,
          context: { timeout: this.timeout, endpoint, requestId },
        });
      }
      if (error instanceof TypeError) {
        throw new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
          cause: error,
          context: { endpoint, requestId },
        });
      }
      throw new AgenticError('UNKNOWN_ERROR', 'An unexpected error occurred', {
        cause: error as Error,
        context: { endpoint, requestId },
      });
    }
  }

  async getBlob(endpoint: string, options?: { signal?: AbortSignal }): Promise<Blob> {
    this.checkRateLimit();

    const requestId = uuidv7();
    const url = `${this.baseUrl}${endpoint}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);
    if (options?.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    const headers: Record<string, string> = {
      'X-Request-ID': requestId,
      Accept: '*/*',
    };
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }
    const correlationId = this.logger?.getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-ID'] = correlationId;
    }

    try {
      const response = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorCode = classifyHttpError(response.status);
        throw new AgenticError(errorCode, `HTTP ${response.status}: ${response.statusText}`, {
          context: { status: response.status, endpoint, requestId },
        });
      }

      return await response.blob();
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof AgenticError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AgenticError('NETWORK_ERROR', 'Request timeout', {
          cause: error,
          context: { timeout: this.timeout, endpoint, requestId },
        });
      }
      if (error instanceof TypeError) {
        throw new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
          cause: error,
          context: { endpoint, requestId },
        });
      }
      throw new AgenticError('UNKNOWN_ERROR', 'An unexpected error occurred', {
        cause: error as Error,
        context: { endpoint, requestId },
      });
    }
  }

  /**
   * PATCH request that sends an `If-Match` header carrying a strong
   * validator.
   *
   * Pairs with `getWithEtag`: the SDK fetches a resource, stashes the
   * returned `ETag`, then replays it here. The server (D.2/D.3) runs a
   * Compare-And-Set against the row's `_version`; a stale token yields
   * `412 Precondition Failed` which the SDK surfaces as a
   * `ConfigConflictError` (see `useGlobalSettings.update`).
   *
   * The `ifMatch` string is the raw header value — including the
   * RFC 7232 double quotes (e.g. `"7"`). Pass it through verbatim from
   * `getWithEtag`'s `etag` field.
   */
  async patchWithIfMatch<T>(endpoint: string, body: unknown, ifMatch: string, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('PATCH', endpoint, body, { headers: { 'If-Match': ifMatch } }, options?.signal);
  }

  /**
   * PUT request that sends an `If-Match` header carrying a strong validator.
   *
   * Mirrors `patchWithIfMatch` for routes whose OCC-guarded write is a PUT
   * rather than a PATCH — e.g. the DNA per-doctor settings toggle
   * (`useDnaReport.setSettings`), which answers `version: 0` before any row
   * exists: `"0"` is still a real create-intent validator there, never an
   * omitted header.
   */
  async putWithIfMatch<T>(endpoint: string, body: unknown, ifMatch: string, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('PUT', endpoint, body, { headers: { 'If-Match': ifMatch } }, options?.signal);
  }

  /**
   * PUT request
   */
  async put<T>(endpoint: string, body?: unknown, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('PUT', endpoint, body, undefined, options?.signal);
  }

  /**
   * DELETE with an `If-Match` strong validator, for OCC-guarded deletes (TASK-1102: a clinician's
   * document-template binding). `ifMatch` is the raw header value, including the quotes.
   */
  async deleteWithIfMatch<T>(endpoint: string, ifMatch: string, options?: { signal?: AbortSignal }): Promise<T> {
    return this.request<T>('DELETE', endpoint, undefined, { headers: { 'If-Match': ifMatch } }, options?.signal);
  }

  /**
   * DELETE request
   */
  async delete<T>(endpoint: string, options?: { signal?: AbortSignal; data?: unknown }): Promise<T> {
    // `data` carries an optional DELETE body (e.g. the break-glass
    // `{ password, confirmationName }` confirmation for dangerous RBAC
    // deletes). Omitted for all pre-existing callers, so the wire format is
    // unchanged unless a body is explicitly supplied.
    return this.request<T>('DELETE', endpoint, options?.data, undefined, options?.signal);
  }

  /**
   * POST request with FormData body (multipart/form-data).
   * Omits Content-Type header so the browser sets the multipart boundary.
   * Auth headers (X-API-Key, X-Tenant-ID, correlation) are included.
   */
  async postFormData<T>(
    endpoint: string,
    formData: FormData,
    options?: { signal?: AbortSignal },
    // Flag used by the auto-retry path so we
    // don't loop forever when the post-refresh response is still 401.
    isRetry = false,
    /** The retry reuses the logical call's request id (TASK-1071). */
    retryRequestId?: string,
  ): Promise<T> {
    const requestId = retryRequestId ?? uuidv7();
    const spanId = generateSpanId();
    const startTime = performance.now();
    const url = `${this.baseUrl}${endpoint}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    if (options?.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    const headers: Record<string, string> = {
      'X-Request-ID': requestId,
    };

    // Admin-plane routes use the admin's own JWT during
    // impersonation; user-plane routes keep the active token.
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }

    const correlationId = this.logger?.getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-ID'] = correlationId;
    }
    // TASK-1071: the host's active trace context, via the OTel propagator — or nothing.
    injectActiveContext(headers);

    this.logger?.debug(`HTTP POST (FormData) ${endpoint}`, {
      operation: 'httpRequest',
      component: 'AgenticClient',
      requestId,
      http: { method: 'POST', url: endpoint },
      attributes: { fullUrl: url, spanId },
    });

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: formData,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const durationMs = Math.round(performance.now() - startTime);

      this.logger?.http(`HTTP POST ${endpoint} ${response.status}`, {
        operation: 'httpResponse',
        component: 'AgenticClient',
        requestId,
        durationMs,
        success: response.ok,
        http: { method: 'POST', url: endpoint, statusCode: response.status, responseTimeMs: durationMs },
        attributes: { spanId },
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        const errorCode = classifyHttpError(response.status);
        const errorMessage = errorData.message || `HTTP ${response.status}: ${response.statusText}`;

        // postFormData now respects the same
        // 401-refresh contract as `request()`, so multipart uploads (voice
        // enrollment etc.) don't fail outright on transient token expiry.
        if (response.status === 401 && !isRetry && this.onUnauthorizedHandler && !AgenticClient.shouldSkipRefresh(endpoint)) {
          try {
            const refreshed = await this.deduplicatedRefresh();
            if (refreshed) {
              return this.postFormData<T>(endpoint, formData, options, true, requestId);
            }
          } catch {
            // Fall through to throw the original 401.
          }
        }

        throw new AgenticError(errorCode, errorMessage, {
          // Same lift as `request()`: keep the gateway's machine-readable `code`.
          context: {
            status: response.status,
            endpoint,
            requestId: echoedRequestId(response, requestId),
            ...(typeof errorData?.code === 'string' ? { code: errorData.code } : {}),
          },
        });
      }

      if (response.status === 204) {
        return undefined as T;
      }

      return response.json();
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof AgenticError) {
        throw error;
      }

      if (error instanceof Error && error.name === 'AbortError') {
        throw new AgenticError('NETWORK_ERROR', 'Request timeout', {
          cause: error,
          context: { timeout: this.timeout, endpoint, requestId },
        });
      }

      if (error instanceof TypeError) {
        throw new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
          cause: error,
          context: { endpoint, requestId },
        });
      }

      throw new AgenticError('UNKNOWN_ERROR', 'An unexpected error occurred', {
        cause: error as Error,
        context: { endpoint, requestId },
      });
    }
  }

  /**
   * Upload FormData using XMLHttpRequest for upload progress reporting.
   * Supports AbortSignal for cancellation and reports progress via onProgress callback.
   */
  uploadFormData<T>(
    endpoint: string,
    formData: FormData,
    options?: {
      signal?: AbortSignal;
      onProgress?: (progress: number) => void;
      /**
       * Request timeout in milliseconds. Pass `0` to disable the timeout entirely (recommended
       * for long-running uploads like large audio files, where `signal` + progress events
       * are used instead). Defaults to the client-wide timeout.
       */
      timeout?: number;
    },
  ): Promise<T> {
    this.checkRateLimit();

    const requestId = uuidv7();
    const spanId = generateSpanId();
    const startTime = performance.now();
    const url = `${this.baseUrl}${endpoint}`;

    const headers: Record<string, string> = {
      'X-Request-ID': requestId,
    };

    // Admin-plane routes use the admin's own JWT during
    // impersonation; user-plane routes keep the active token.
    const authToken = this.resolveAuthToken(endpoint);
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (this.apiKey) {
      headers['X-API-Key'] = this.apiKey;
    }
    if (this.tenantId) {
      headers['X-Tenant-ID'] = this.tenantId;
    }

    const correlationId = this.logger?.getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-ID'] = correlationId;
    }
    // TASK-1071: the host's active trace context, via the OTel propagator — or nothing.
    injectActiveContext(headers);

    this.logger?.debug(`HTTP POST (FormData/XHR) ${endpoint}`, {
      operation: 'httpRequest',
      component: 'AgenticClient',
      requestId,
      http: { method: 'POST', url: endpoint },
      attributes: { fullUrl: url, spanId },
    });

    return new Promise<T>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);

      for (const [key, value] of Object.entries(headers)) {
        xhr.setRequestHeader(key, value);
      }

      const effectiveTimeout = options?.timeout ?? this.timeout;
      // XHR treats `timeout === 0` as "no timeout", which we want for arbitrary-size uploads.
      xhr.timeout = effectiveTimeout;

      if (options?.signal) {
        if (options.signal.aborted) {
          reject(
            new AgenticError('NETWORK_ERROR', 'Request aborted', {
              context: { endpoint, requestId },
            }),
          );
          return;
        }
        options.signal.addEventListener('abort', () => xhr.abort(), { once: true });
      }

      xhr.upload.onprogress = (event: ProgressEvent) => {
        if (event.lengthComputable && options?.onProgress) {
          const progress = Math.round((event.loaded / event.total) * 100);
          options.onProgress(progress);
        }
      };

      xhr.onload = () => {
        const durationMs = Math.round(performance.now() - startTime);

        this.logger?.http(`HTTP POST ${endpoint} ${xhr.status}`, {
          operation: 'httpResponse',
          component: 'AgenticClient',
          requestId,
          durationMs,
          success: xhr.status >= 200 && xhr.status < 300,
          http: { method: 'POST', url: endpoint, statusCode: xhr.status, responseTimeMs: durationMs },
          attributes: { spanId },
        });

        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as T);
          } catch {
            resolve(undefined as T);
          }
        } else {
          let errorData: Record<string, unknown> = {};
          try {
            errorData = JSON.parse(xhr.responseText);
          } catch {
            // ignore parse errors
          }
          const errorCode = classifyHttpError(xhr.status);
          const errorMessage = (errorData.message as string) || `HTTP ${xhr.status}: ${xhr.statusText}`;
          reject(
            new AgenticError(errorCode, errorMessage, {
              context: { status: xhr.status, endpoint, requestId },
            }),
          );
        }
      };

      xhr.onerror = () => {
        reject(
          new AgenticError('NETWORK_ERROR', 'Network error - check your connection', {
            context: { endpoint, requestId },
          }),
        );
      };

      xhr.ontimeout = () => {
        reject(
          new AgenticError('NETWORK_ERROR', 'Request timeout', {
            context: { timeout: effectiveTimeout, endpoint, requestId },
          }),
        );
      };

      xhr.onabort = () => {
        reject(
          new AgenticError('NETWORK_ERROR', 'Request aborted', {
            context: { endpoint, requestId },
          }),
        );
      };

      xhr.send(formData);
    });
  }

  /**
   * Get the base URL
   */
  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * The explicit WebSocket base from `ApiConfig.wsUrl`, when set.
   * Lets a consumer route REST through a same-origin BFF proxy (`baseUrl`)
   * while WebSocket upgrades go directly to the gateway.
   */
  getWsUrl(): string | undefined {
    return this.wsUrl;
  }

  /**
   * Base URL for Server-Sent Events (SSE) streams.
   *
   * SSE, like WebSocket upgrades, should hit the gateway DIRECTLY rather than
   * proxy a long-lived stream through a REST BFF (serverless/edge proxies can
   * buffer or time out streaming responses). So when an explicit gateway base
   * (`wsUrl`) is configured — the BFF-split deployment — streams open there,
   * normalized to http(s) and carrying the gateway's `/api/v1` prefix (which
   * the REST `baseUrl` already includes). With no `wsUrl` (REST base already
   * points at the gateway) this returns `baseUrl` unchanged, so single-origin
   * consumers are unaffected.
   *
   * The stream TICKET is still minted through the REST client (`baseUrl`), so
   * auth/tenant injection at a BFF continues to apply; only the EventSource
   * open target moves to the gateway.
   */
  getStreamBaseUrl(): string {
    if (!this.wsUrl) return this.baseUrl;
    const httpOrigin = this.wsUrl.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/$/, '');
    return `${httpOrigin}/api/v1`;
  }

  getAccessToken(): string | undefined {
    return this.accessToken;
  }

  updateAccessToken(token: string): void {
    this.logger?.info('Access token updated', {
      operation: 'updateAccessToken',
      component: 'AgenticClient',
    });
    this.accessToken = token;
  }

  clearAccessToken(): void {
    this.logger?.info('Access token cleared', {
      operation: 'clearAccessToken',
      component: 'AgenticClient',
    });
    this.accessToken = undefined;
  }

  getApiKey(): string | undefined {
    return this.apiKey;
  }

  updateApiKey(apiKey: string): void {
    this.logger?.info('API key updated', {
      operation: 'updateApiKey',
      component: 'AgenticClient',
    });
    this.apiKey = apiKey;
  }

  clearApiKey(): void {
    this.logger?.info('API key cleared', {
      operation: 'clearApiKey',
      component: 'AgenticClient',
    });
    this.apiKey = undefined;
  }

  getTenantId(): string | undefined {
    return this.tenantId;
  }

  updateTenantId(tenantId: string): void {
    this.logger?.info('Tenant ID updated', {
      operation: 'updateTenantId',
      component: 'AgenticClient',
    });
    this.tenantId = tenantId;
  }

  clearTenantId(): void {
    this.logger?.info('Tenant ID cleared', {
      operation: 'clearTenantId',
      component: 'AgenticClient',
    });
    this.tenantId = undefined;
  }

  private async deduplicatedRefresh(): Promise<boolean> {
    if (this.inflightRefresh) {
      return this.inflightRefresh;
    }

    this.inflightRefresh = this.onUnauthorizedHandler!();
    try {
      return await this.inflightRefresh;
    } finally {
      this.inflightRefresh = null;
    }
  }

  /**
   * Register a callback invoked when a 401 Unauthorized response is received.
   * The callback should attempt to refresh the access token and return `true`
   * if the token was refreshed successfully (the original request will be retried),
   * or `false` to propagate the 401 error.
   */
  setOnUnauthorized(handler: () => Promise<boolean>): void {
    this.onUnauthorizedHandler = handler;
  }

  // =========================================================================
  // Impersonation
  //
  // The admin's original JWT lives in a module-level WeakMap keyed by `this`.
  // It is NOT a field on the instance so it cannot leak via Object.keys,
  // JSON.stringify, Zustand snapshots, or BroadcastChannel structured clone.
  // =========================================================================

  /**
   * Begin an impersonation session by stashing the caller's current admin
   * JWT in a non-enumerable, non-serializable store. Must be paired with
   * `stopImpersonation()` to restore the original token.
   *
   * After calling this, `updateAccessToken(impersonatedJwt)` is the caller's
   * responsibility (see `useAuth.impersonate`).
   *
   * @throws if `token` is empty or impersonation is already active.
   */
  startImpersonation(token: string): void {
    if (typeof token !== 'string' || token.length === 0) {
      throw new AgenticError('VALIDATION_ERROR', 'startImpersonation requires a non-empty token', {
        context: { operation: 'startImpersonation' },
      });
    }
    if (impersonationTokens.has(this)) {
      throw new AgenticError('VALIDATION_ERROR', 'Impersonation already active — call stopImpersonation first', {
        context: { operation: 'startImpersonation' },
      });
    }
    impersonationTokens.set(this, token);
    this.logger?.info('Impersonation started', {
      operation: 'startImpersonation',
      component: 'AgenticClient',
    });
  }

  /**
   * End an impersonation session and return the original admin token, which
   * the caller is expected to feed back into `updateAccessToken()`.
   *
   * Returns `undefined` if no impersonation was active. Idempotent — the
   * second call returns `undefined`.
   */
  stopImpersonation(): string | undefined {
    const token = impersonationTokens.get(this);
    impersonationTokens.delete(this);
    if (token !== undefined) {
      this.logger?.info('Impersonation stopped', {
        operation: 'stopImpersonation',
        component: 'AgenticClient',
      });
    }
    return token;
  }

  /**
   * Whether an impersonation session is currently active.
   */
  isImpersonating(): boolean {
    return impersonationTokens.has(this);
  }

  /**
   * Refresh the stashed admin token WITHOUT changing the active
   * (impersonation) `accessToken`.
   *
   * During impersonation admin-plane requests are sent with the stashed admin
   * JWT (see `resolveAuthToken`). The host's auto-refresh flow refreshes the
   * admin token while impersonation stays active; it calls this so the stash
   * tracks the fresh admin JWT and admin-plane requests never carry a stale
   * one. No-op when not impersonating (it must never *start* impersonation).
   */
  updateImpersonationOriginalToken(token: string): void {
    if (typeof token !== 'string' || token.length === 0) return;
    if (impersonationTokens.has(this)) {
      impersonationTokens.set(this, token);
    }
  }

  /**
   * Resolve the bearer token for a request to `endpoint`.
   *
   * `@arcaai/vox` is business-plane only (TASK-890, OD-F/OD-K): it carries
   * no management surface, so an admin-plane route (`/admin/*`, and the two
   * legacy non-`/admin/` admin-only surfaces `isAdminPlanePath` also covers)
   * is REFUSED outright rather than routed with a stashed admin JWT during
   * impersonation, as it once was — administration lives in
   * `@arcaai/vox-node`'s `hope.admin.*` or the admin console. Every
   * user-plane route is unaffected: it keeps returning the active token
   * (the impersonated user's token while impersonating, else the caller's
   * own).
   */
  private resolveAuthToken(endpoint: string): string | undefined {
    if (isAdminPlanePath(endpoint)) {
      throw new AdminPlaneRefusedError(endpoint);
    }
    return this.accessToken;
  }

  // =========================================================================
  // Session refresh token
  //
  // Held in a module-level WeakMap keyed by `this`, mirroring the
  // impersonation-token discipline above. Captured from the login response
  // (`useAuth.login`) and consumed by the `onUnauthorized` handler that
  // `AgenticProvider` registers so a 401 transparently refreshes the access
  // token. Never stored on the instance, in the store, or in localStorage.
  // =========================================================================

  /**
   * Stash the session refresh token in the in-memory WeakMap. Passing an
   * empty string clears it (treated as "no token").
   */
  setRefreshToken(token: string): void {
    if (typeof token !== 'string' || token.length === 0) {
      refreshTokens.delete(this);
      return;
    }
    refreshTokens.set(this, token);
  }

  /**
   * Read the in-memory session refresh token, or `undefined` when absent.
   */
  getRefreshToken(): string | undefined {
    return refreshTokens.get(this);
  }

  /**
   * Whether an in-memory session refresh token is currently held.
   */
  hasRefreshToken(): boolean {
    return refreshTokens.has(this);
  }

  /**
   * Clear the in-memory session refresh token (e.g. on logout).
   */
  clearRefreshToken(): void {
    refreshTokens.delete(this);
  }
}
