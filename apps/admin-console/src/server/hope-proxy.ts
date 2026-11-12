import 'server-only';
import { gatewayUrl } from '@/server/gateway';
import { renewImpersonation } from '@/server/impersonation';
import { refreshSession } from '@/server/refresh';
import { createLogger, type Logger } from '@/server/logger';
import { clearSession, getSession, isElevated, setSession, type SessionPayload } from '@/server/session';

/**
 * Request headers forwarded verbatim to the gateway (allowlist).
 * `user-agent` rides along so gateway audit rows record the operator's
 * browser, not undici's "node" default.
 */
const FORWARDED_REQUEST_HEADERS = ['content-type', 'if-match', 'idempotency-key', 'user-agent', 'traceparent', 'tracestate'] as const;

/** The correlation id: forwarded to the gateway and returned to the browser. */
const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** The browser's request id when well-formed, otherwise a fresh one (originated here at the edge). */
export function resolveRequestId(request: Request): string {
  const inbound = request.headers.get(REQUEST_ID_HEADER);
  return inbound && REQUEST_ID_PATTERN.test(inbound) ? inbound : crypto.randomUUID();
}

const proxyLog = createLogger('hope-proxy');
const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+|[0-9a-f]{24,})$/i;

/** `/api/hope/admin/agents/:id`: segments that look like ids become `:id`, so a line never carries one. */
export function routeTemplate(prefix: string, segments: readonly string[]): string {
  return `${prefix}/${segments.map((segment) => (ID_SEGMENT.test(segment) ? ':id' : segment)).join('/')}`;
}

/**
 * One gateway call, logged ONLY when it fails: an upstream 5xx (warn; the gateway already wrote its
 * own error line, this one says the console relayed it) or a timeout / network error (error). A
 * successful call writes nothing, because the gateway's access line already covers it. A transport
 * failure becomes a 504 / 502 here, so Next's `onRequestError` does not log the same event again.
 */
export async function observedGatewayFetch(
  url: string,
  init: RequestInit,
  ctx: { route: string; requestId: string; logger?: Logger },
): Promise<Response> {
  const log = ctx.logger ?? proxyLog;
  const method = init.method ?? 'GET';
  const startedAt = Date.now();
  try {
    const response = await fetch(url, init);
    if (response.status >= 500) {
      log.warn('Gateway returned a server error', { method, route: ctx.route, status: response.status, durationMs: Date.now() - startedAt, requestId: ctx.requestId });
    }
    return response;
  } catch (error) {
    const name = error instanceof Error ? error.name : 'Error';
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    // The error message is deliberately not logged: it can echo request data.
    log.error(timedOut ? 'Gateway call timed out' : 'Gateway call failed', {
      method,
      route: ctx.route,
      durationMs: Date.now() - startedAt,
      requestId: ctx.requestId,
      error: { type: name },
    });
    return Response.json(
      { message: timedOut ? 'The gateway timed out' : 'The gateway is unreachable' },
      { status: timedOut ? 504 : 502, headers: { [REQUEST_ID_HEADER]: ctx.requestId } },
    );
  }
}

/** Response headers surfaced back to the browser (allowlist). Cache-Control
 * rides along so the gateway's `no-store` surfaces (e.g. the Prisma Studio
 * shell) keep their caching posture. */
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'etag', 'cache-control'] as const;

const BODYLESS_METHODS = new Set(['GET', 'HEAD']);

/**
 * Gateway route prefixes (as path segments) that are platform-wide by
 * definition and refuse a working tenant (403): the working tenant is never
 * forwarded to them, so a super admin can use them without clearing the tenant
 * they are working in: model residency and the model registry.
 */
const PLATFORM_WIDE_PREFIXES: readonly (readonly string[])[] = [
  ['admin', 'model-residency'],
  ['admin', 'ai-models'],
  // TASK-1050 — platform guardrail control: super admin in a tenant-less context only.
  // `admin/guardrail/availability` (super admin, per tenant) and the tenant route
  // `admin/guardrail/policy` deliberately keep the working tenant.
  ['admin', 'guardrail', 'policy-keys'],
  ['admin', 'guardrail', 'judge-models'],
  ['admin', 'guardrail', 'judge-lanes'],
  ['admin', 'guardrail', 'dry-run'],
  ['admin', 'guardrail', 'metrics'],
  ['admin', 'guardrail', 'model-selection'],
];

/**
 * Tenant-scoped routes under a platform-wide prefix, which keep the working
 * tenant: the model catalogue is read FOR a tenant (the agent model picker).
 */
const TENANT_SCOPED_EXCEPTIONS: readonly (readonly string[])[] = [
  ['admin', 'ai-models', 'catalogue'],
  // TASK-1175: the opt-outs list and switch are read and written FOR the working tenant.
  ['admin', 'ai-models', 'opt-outs'],
];

function matchesPrefix(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((segment, i) => path[i] === segment);
}

function isPlatformWide(path: readonly string[]): boolean {
  if (TENANT_SCOPED_EXCEPTIONS.some((prefix) => matchesPrefix(path, prefix))) return false;
  return PLATFORM_WIDE_PREFIXES.some((prefix) => matchesPrefix(path, prefix));
}

/**
 * Marks a 401 the BFF itself minted because the session is gone, as opposed to
 * a passthrough of the gateway's own 401 — which may be an authorization or
 * step-up failure on a perfectly live session. The client redirects to /login
 * on this header, because the bodies cannot tell the two apart: a missing
 * cookie and a gateway authorization failure both read "Unauthorized".
 * `FORWARDED_RESPONSE_HEADERS` is an allowlist, so the gateway can never
 * inject it — keep it that way.
 */
function sessionLost(message: string, requestId: string): Response {
  return Response.json({ message }, { status: 401, headers: { 'x-session-expired': '1', [REQUEST_ID_HEADER]: requestId } });
}

/**
 * Not a lost session: the operator stays signed in, so `x-session-expired` is deliberately absent.
 * The reader of this response is whoever pressed the button, so the message says what to do.
 */
async function endImpersonation(session: SessionPayload, requestId: string): Promise<Response> {
  if (session.impersonation) {
    await setSession({
      ...session,
      accessToken: session.impersonation.originalAccessToken,
      refreshToken: session.impersonation.originalRefreshToken,
      impersonation: undefined,
    });
  }
  return Response.json(
    { code: 'IMPERSONATION_EXPIRED', message: 'Impersonation has ended and could not be renewed. Impersonate the user again, then retry.' },
    { status: 401, headers: { [REQUEST_ID_HEADER]: requestId } },
  );
}

function buildHeaders(request: Request, path: readonly string[], session: SessionPayload, requestId: string): Headers {
  const headers = new Headers();
  headers.set(REQUEST_ID_HEADER, requestId);
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const token = session.impersonation?.accessToken ?? session.accessToken;
  headers.set('authorization', `Bearer ${token}`);
  // The console speaks the current consultation lifecycle vocabulary; without this header the
  // gateway projects `status` onto the retired one for older integrators.
  headers.set('x-hope-lifecycle', '2');
  // Tenant-bound users must never send X-Tenant-Id (gateway 400s on
  // mismatch); elevated users send it only after picking a working tenant.
  // While impersonating, the act-as JWT is already bound to the target's
  // own tenant — the operator's working-tenant pick (selected before
  // impersonating started) must never ride along, or it diverges from the
  // JWT and the gateway 400s every proxied call.
  if (!session.impersonation && session.workingTenantId && isElevated(session.user) && !isPlatformWide(path)) {
    headers.set('x-tenant-id', session.workingTenantId);
  }
  return headers;
}

/**
 * Rebuild the gateway path from Next's catch-all segments, RE-ENCODING each
 * one. `params.path` is percent-DECODED (Next splits the pathname on literal
 * `/` then `decodeURIComponent`s each segment), so a file key that arrived
 * encoded — e.g. `files/2026%2F07%2F.../complete.wav` — reaches us as a single
 * segment holding real slashes. A plain `path.join('/')` would forward those
 * as separator slashes, and the gateway's single-segment
 * `@Get('buckets/:name/files/:key')` route can't match the multi-segment tail
 * → 404. Encoding each segment restores the `%2F` so `:key` matches.
 */
function encodeGatewayPath(path: string[]): string {
  return path.map(encodeURIComponent).join('/');
}

async function sendToGateway(
  request: Request,
  path: string[],
  search: string,
  session: SessionPayload,
  body: ArrayBuffer | null,
  requestId: string,
): Promise<Response> {
  return observedGatewayFetch(
    gatewayUrl(encodeGatewayPath(path), search),
    {
      method: request.method,
      headers: buildHeaders(request, path, session, requestId),
      body: body && body.byteLength > 0 ? body : undefined,
      cache: 'no-store',
      redirect: 'manual',
    },
    { route: routeTemplate('/api/hope', path), requestId },
  );
}

function toClientResponse(gatewayResponse: Response, requestId: string): Response {
  const headers = new Headers();
  headers.set(REQUEST_ID_HEADER, requestId);
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = gatewayResponse.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(gatewayResponse.body, { status: gatewayResponse.status, headers });
}

/**
 * BFF catch-all proxy: /api/hope/<path> -> ${API_URL}/api/v1/<path>.
 * Attaches the bearer token server-side (tokens are never client-readable),
 * forwards the optimistic-concurrency headers, and transparently recovers
 * from an expired access token with a single-flight refresh + one retry.
 */
export async function handleProxy(request: Request, path: string[]): Promise<Response> {
  const requestId = resolveRequestId(request);
  const session = await getSession();
  if (!session) {
    return sessionLost('Unauthorized', requestId);
  }

  const { search } = new URL(request.url);
  // Buffer the body once so the 401-retry can resend it.
  const body = BODYLESS_METHODS.has(request.method) ? null : await request.arrayBuffer();

  const first = await sendToGateway(request, path, search, session, body, requestId);
  if (first.status !== 401) {
    return toClientResponse(first, requestId);
  }

  // An act-as token is renewed as the same target. If that is refused the impersonation ends, and
  // the request is NEVER replayed as the operator: a clinical write must not land under another
  // identity (BUG-103). Otherwise rotate the refresh token (single-flight — single-use tokens).
  let recovered: SessionPayload | null;
  if (session.impersonation) {
    recovered = await renewImpersonation(session);
    if (!recovered) return await endImpersonation(session, requestId);
  } else {
    recovered = await refreshSession(session);
  }

  if (recovered) {
    const retried = await sendToGateway(request, path, search, recovered, body, requestId);
    if (retried.status !== 401) {
      return toClientResponse(retried, requestId);
    }
    // The access token was just refreshed, so a lingering 401 is NOT session
    // expiry — it is an authorization / step-up re-auth failure (e.g. a wrong
    // password on reveal/rotate). Surface the gateway's real error and keep
    // the session intact; a mistyped step-up password must not log the user
    // out. (Impersonation keeps the stricter clear-on-401 recovery below.)
    if (!session.impersonation) {
      return toClientResponse(retried, requestId);
    }
  }

  await clearSession();
  return sessionLost('Session expired', requestId);
}
