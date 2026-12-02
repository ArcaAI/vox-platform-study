import { randomUUID } from 'node:crypto';

import type { ActorTier } from '../catalog/types.js';
import { DEFAULT_TIMEOUT_MS, SYSTEM_TENANT_ID, type ServiceAccountConfig } from '../config.js';
import { redact, redactText } from './redact.js';

const TOKEN_PATH = '/api/v1/auth/service-token';
const REFRESH_SKEW_MS = 60_000;
const USER_AGENT = 'arcaai-mcp/0.1.0';
export const MAX_RESULT_CHARS = 64_000;
/** Bytes read from a gateway response before the read stops (AC-10). */
export const MAX_RESPONSE_BYTES = 1024 * 1024;

export interface GatewayRequest {
  method: string;
  path: string;
  query?: Record<string, string | number | boolean>;
  body?: unknown;
  ifMatch?: string;
  /** Sent as `X-Request-Id`. Generated when absent. */
  requestId?: string;
}

export interface GatewayResponse {
  status: number;
  body: unknown;
  truncated: boolean;
  requestId: string;
}

export interface Gateway {
  request(input: GatewayRequest, signal?: AbortSignal): Promise<GatewayResponse>;
}

/** Supplies the credential headers for a gateway call. */
export interface Authorizer {
  /** Whether a 401 may be retried once with a refreshed credential. Only a service account can refresh. */
  readonly retriesOn401: boolean;
  /**
   * Headers for the next call. `rejected` is the credential the gateway just
   * answered 401 to; a fresh one is fetched unless another caller already did.
   */
  headers(rejected?: string): Promise<{ headers: Record<string, string>; credential: string }>;
}

interface TokenResponse {
  accessToken: string;
  expiresIn: number;
  scopes: string[];
  tenantId: string;
}

interface CachedToken {
  accessToken: string;
  scopes: string[];
  tenantId: string;
  expiresAt: number;
}

export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseToken(body: unknown): TokenResponse {
  if (!isRecord(body)) throw new GatewayError('Service-account token response was not an object');
  const { accessToken, expiresIn, scopes, tenantId } = body;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new GatewayError('Service-account token response omitted accessToken');
  }
  if (typeof expiresIn !== 'number' || expiresIn <= 0) {
    throw new GatewayError('Service-account token response omitted expiresIn');
  }
  if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== 'string')) {
    throw new GatewayError('Service-account token response omitted scopes');
  }
  if (typeof tenantId !== 'string' || tenantId.length === 0) {
    throw new GatewayError('Service-account token response omitted tenantId');
  }
  return { accessToken, expiresIn, scopes, tenantId };
}

/** Map an aborted fetch to a message that says which signal fired. */
function fetchFailure(error: unknown, what: string, timeoutMs: number, signal: AbortSignal | undefined): GatewayError {
  if (signal?.aborted) return new GatewayError(`${what} was cancelled`);
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError') return new GatewayError(`${what} timed out after ${timeoutMs}ms`);
  if (name === 'AbortError') return new GatewayError(`${what} was cancelled`);
  const message = error instanceof Error ? error.message : 'request failed';
  return new GatewayError(`${what} failed: ${message}`);
}

export interface SessionOptions {
  /** A tenant-admin session may never be bound to SYSTEM. */
  actorTier?: ActorTier;
  timeoutMs?: number;
}

/**
 * Service-account credential: exchanges the client secret for a short-lived
 * token, caches it, and refreshes it single-flight.
 *
 * The first exchange pins the tenant. A later refresh that returns a different
 * tenant, or SYSTEM for a tenant admin, poisons the session: that call and
 * every later one fail closed (AC-13).
 */
export class ServiceAccountSession implements Authorizer {
  readonly retriesOn401 = true;
  private cached: CachedToken | undefined;
  private inflight: Promise<CachedToken> | undefined;
  private pinnedTenantId: string | undefined;
  private refusal: string | undefined;
  private readonly timeoutMs: number;

  constructor(
    private readonly baseUrl: string,
    private readonly credentials: ServiceAccountConfig,
    private readonly fetchImpl: typeof fetch,
    private readonly options: SessionOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  get tenantId(): string | null {
    return this.cached?.tenantId ?? null;
  }

  get scopes(): string[] {
    return this.cached?.scopes ?? [];
  }

  async authenticate(): Promise<CachedToken> {
    return this.token(undefined);
  }

  async headers(rejected?: string): Promise<{ headers: Record<string, string>; credential: string }> {
    const token = await this.token(rejected);
    return { headers: { 'X-Service-Account-Token': token.accessToken }, credential: token.accessToken };
  }

  private async token(rejected: string | undefined): Promise<CachedToken> {
    if (this.refusal) throw new GatewayError(this.refusal);
    const cached = this.cached;
    const fresh = cached && cached.expiresAt - REFRESH_SKEW_MS > Date.now();
    if (cached && fresh && cached.accessToken !== rejected) return cached;

    // Single flight: every caller that needs a new token joins one exchange.
    this.inflight ??= this.exchange().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async exchange(): Promise<CachedToken> {
    const body: Record<string, string> = {
      clientId: this.credentials.clientId,
      clientSecret: this.credentials.clientSecret,
    };
    if (this.credentials.workingTenantId) body.workingTenantId = this.credentials.workingTenantId;

    // The exchange is shared by every waiting caller, so only the timeout
    // aborts it, never one caller's cancellation.
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${TOKEN_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': USER_AGENT },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw fetchFailure(error, 'Service-account token exchange', this.timeoutMs, undefined);
    }
    const payload = await response.json().catch(() => undefined);
    if (!response.ok) {
      throw new GatewayError(`Service-account token exchange failed with HTTP ${response.status}`);
    }
    const parsed = parseToken(payload);
    this.checkTenant(parsed.tenantId);
    this.cached = {
      accessToken: parsed.accessToken,
      scopes: parsed.scopes,
      tenantId: parsed.tenantId,
      expiresAt: Date.now() + parsed.expiresIn * 1000,
    };
    return this.cached;
  }

  private checkTenant(tenantId: string): void {
    let reason: string | undefined;
    if (this.options.actorTier === 'tenant-admin' && tenantId === SYSTEM_TENANT_ID) {
      reason = 'Tenant-admin mode resolved the SYSTEM tenant. Set HOPE_WORKING_TENANT_ID to the customer tenant this agent should administer.';
    } else if (this.pinnedTenantId === undefined && this.credentials.workingTenantId && this.credentials.workingTenantId !== tenantId) {
      reason = 'The service-account token is bound to a tenant other than the working tenant HOPE_WORKING_TENANT_ID names.';
    } else if (this.pinnedTenantId !== undefined && this.pinnedTenantId !== tenantId) {
      reason = 'A service-account token refresh returned a different tenant than the session was opened on.';
    }
    if (reason) {
      this.cached = undefined;
      this.refusal = `${reason} This session refuses further calls; restart the MCP server.`;
      throw new GatewayError(this.refusal);
    }
    this.pinnedTenantId ??= tenantId;
  }
}

/** API-key credential: fixed headers, never refreshed, so a 401 is final. */
export function apiKeyAuthorizer(headers: Record<string, string>): Authorizer {
  return {
    retriesOn401: false,
    headers: async () => ({ headers, credential: '' }),
  };
}

/**
 * Resolve `path` against the gateway and check that nothing (a `..` segment,
 * an encoded slash a URL parser decodes) moved it off the filled template.
 */
function buildUrl(baseUrl: string, path: string, query: GatewayRequest['query']): string {
  const base = new URL(`${baseUrl}/`);
  const url = new URL(path, base);
  if (url.origin !== base.origin || url.pathname !== path) {
    throw new GatewayError('The action path resolved outside its template; the call was not sent');
  }
  for (const [key, value] of Object.entries(query ?? {})) {
    url.searchParams.append(key, String(value));
  }
  return url.toString();
}

async function readCapped(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated };
}

/** Parsed JSON with field redaction, or non-JSON text with text redaction. */
function redactedBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return redact(JSON.parse(text));
  } catch {
    return redactText(text);
  }
}

/** Redacted body, cut to MAX_RESULT_CHARS when its JSON form is longer. */
function presentBody(read: { text: string; truncated: boolean }): { body: unknown; truncated: boolean } {
  if (read.truncated) return { body: redactText(read.text).slice(0, MAX_RESULT_CHARS), truncated: true };
  const body = redactedBody(read.text);
  const text = body === undefined ? '' : JSON.stringify(body);
  if (text.length <= MAX_RESULT_CHARS) return { body, truncated: false };
  return { body: text.slice(0, MAX_RESULT_CHARS), truncated: true };
}

export interface GatewayOptions {
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export class HopeGateway implements Gateway {
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch,
    private readonly authorizer: Authorizer,
    options: GatewayOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  async request(input: GatewayRequest, signal?: AbortSignal): Promise<GatewayResponse> {
    const requestId = input.requestId ?? randomUUID();
    const url = buildUrl(this.baseUrl, input.path, input.query);
    const first = await this.send(input, url, requestId, undefined, signal);
    if (first.response.status !== 401 || !this.authorizer.retriesOn401) return first.response;
    // One retry, and only after a forced refresh of the credential that was refused.
    return (await this.send(input, url, requestId, first.credential, signal)).response;
  }

  private async send(
    input: GatewayRequest,
    url: string,
    requestId: string,
    rejected: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ response: GatewayResponse; credential: string }> {
    if (signal?.aborted) throw new GatewayError('HOPE gateway request was cancelled');
    const auth = await this.authorizer.headers(rejected);
    const headers = new Headers({
      accept: 'application/json',
      'user-agent': USER_AGENT,
      'x-request-id': requestId,
      ...auth.headers,
    });
    if (input.body !== undefined) headers.set('content-type', 'application/json');
    if (input.ifMatch) headers.set('if-match', input.ifMatch);

    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      const response = await this.fetchImpl(url, {
        method: input.method,
        headers,
        body: input.body === undefined ? undefined : JSON.stringify(input.body),
        signal: combined,
      });
      const presented = presentBody(await readCapped(response, this.maxResponseBytes));
      return { response: { status: response.status, ...presented, requestId }, credential: auth.credential };
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw fetchFailure(error, 'HOPE gateway request', this.timeoutMs, signal);
    }
  }
}
