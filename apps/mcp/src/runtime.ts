import { randomUUID } from 'node:crypto';

import type { Config } from './config.js';
import { visibleActions } from './catalog/filter.js';
import type { Actor, HopeAction } from './catalog/types.js';
import { apiKeyAuthorizer, GatewayError, HopeGateway, ServiceAccountSession, type Gateway, type GatewayResponse } from './hope/client.js';

/** One stderr line per gateway call. Never carries a body, a path param or a credential. */
export interface AuditLine {
  actionId: string;
  method: string;
  /** HTTP status, or null when the call failed before a response arrived. */
  status: number | null;
  requestId: string;
  durationMs: number;
}

export type AuditSink = (line: AuditLine) => void;

export const stderrAudit: AuditSink = (line) => {
  process.stderr.write(`${JSON.stringify({ event: 'hope_mcp_call', ...line })}\n`);
};

export interface Runtime {
  actor: Actor;
  /** The catalog after the action deny list. Actor visibility is applied per call. */
  actions: readonly HopeAction[];
  gateway: Gateway;
  /** Only GET actions may run; the write tool is not registered. */
  readOnly: boolean;
  audit?: AuditSink;
}

/**
 * Actions hidden unless `HOPE_MCP_ALLOW_ACTIONS` names them (AC-8): secret
 * issuance and rotation, temporary passwords, and storage credentials. A
 * returned secret would land in the agent's context. Every id here exists in
 * the generated catalog (pinned by a test).
 */
export const DEFAULT_DENY_ACTIONS: readonly string[] = [
  'post_admin_api_keys',
  'post_admin_api_keys_id_rotate',
  'post_admin_webhooks',
  'post_admin_webhooks_id_rotate_secret',
  'post_admin_workflow_definitions_slug_slug_webhook_secret',
  'post_admin_users_id_reset_password',
  'get_admin_tenants_storage_keys',
  'post_admin_tenants_storage_keys',
  'get_admin_tenants_storage_buckets_id_presigned_url',
];

/**
 * Secret-issuing routes the generated catalog does not contain today (the
 * gateway forbids them to a service account), denied anyway so a manifest
 * change cannot expose them. A test fails when one appears in the catalog, so
 * it moves to DEFAULT_DENY_ACTIONS deliberately.
 */
export const RESERVED_DENY_ACTIONS: readonly string[] = [
  'post_admin_service_accounts',
  'post_admin_service_accounts_id_rotate',
  'post_admin_settings_id_reveal',
];

/** Default deny list minus the allow list, plus the explicit deny list. An explicit deny wins. */
export function applyActionPolicy(
  catalog: readonly HopeAction[],
  policy: { allowActions: readonly string[]; denyActions: readonly string[] },
): HopeAction[] {
  const allowed = new Set(policy.allowActions);
  const denied = new Set([...DEFAULT_DENY_ACTIONS.filter((id) => !allowed.has(id)), ...RESERVED_DENY_ACTIONS, ...policy.denyActions]);
  return catalog.filter((action) => !denied.has(action.id));
}

export type InvokeKind = 'read' | 'write';

export interface InvokeOptions {
  /** `read` is the GET tool, `write` the tool for every other method. */
  kind: InvokeKind;
  /** The MCP request's abort signal. */
  signal?: AbortSignal;
}

export interface InvokeInput {
  actionId: string;
  pathParams?: Record<string, string>;
  query?: Record<string, string | number | boolean>;
  body?: unknown;
  ifMatch?: string;
}

export interface InvokeResult {
  ok: boolean;
  status: number;
  actionId: string;
  body: unknown;
  truncated: boolean;
  requestId: string;
  message?: string;
}

export class InvokeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvokeError';
  }
}

const PARAM = /\{([^}]+)\}/g;

const DOT_SEGMENTS = new Set(['.', '..']);

const MAX_DECODE_ROUNDS = 10;

/**
 * Every form a value takes as it is percent-decoded until it is stable, so
 * `%252e` is seen as `.`. A malformed escape, or a value still changing after
 * MAX_DECODE_ROUNDS, is refused rather than passed unchecked.
 */
function decodedForms(name: string, value: string): string[] {
  const forms = [value];
  let current = value;
  for (let round = 0; round < MAX_DECODE_ROUNDS; round += 1) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      throw new InvokeError(`Path parameter ${name} has a malformed percent-escape`);
    }
    if (next === current) return forms;
    forms.push(next);
    current = next;
  }
  throw new InvokeError(`Path parameter ${name} is percent-encoded too many times`);
}

/** A path param fills exactly one segment: no dot segment, no separator, raw or percent-encoded. */
function assertSegment(name: string, value: string): void {
  for (const form of decodedForms(name, value)) {
    if (DOT_SEGMENTS.has(form) || form.includes('/') || form.includes('\\')) {
      throw new InvokeError(`Path parameter ${name} must be a single path segment (no '.', '..', '/' or '\\')`);
    }
  }
}

export function fillPath(template: string, pathParams: Record<string, string> | undefined): string {
  const params = pathParams ?? {};
  const missing: string[] = [];
  const used = new Set<string>();
  const path = template.replace(PARAM, (_match, name: string) => {
    used.add(name);
    const value = params[name];
    if (!value) {
      missing.push(name);
      return '';
    }
    assertSegment(name, value);
    return encodeURIComponent(value);
  });
  if (missing.length > 0) throw new InvokeError(`Missing path parameter(s): ${missing.join(', ')}`);
  const extra = Object.keys(params).filter((name) => !used.has(name));
  if (extra.length > 0) throw new InvokeError(`Unknown path parameter(s): ${extra.join(', ')}`);
  return path;
}

/** Actions this session may call: actor visibility, then read-only mode. */
export function callableActions(runtime: Runtime): HopeAction[] {
  const visible = visibleActions(runtime.actions, runtime.actor);
  return runtime.readOnly ? visible.filter((action) => action.method === 'GET') : visible;
}

export function listActions(
  runtime: Runtime,
  query: { area?: string; method?: string; search?: string; limit?: number; offset?: number },
): { total: number; actions: HopeAction[] } {
  const search = query.search?.trim().toLowerCase();
  const matched = callableActions(runtime).filter((action) => {
    if (query.area && action.area !== query.area) return false;
    if (query.method && action.method !== query.method.toUpperCase()) return false;
    if (!search) return true;
    return action.id.includes(search) || action.path.toLowerCase().includes(search) || action.area.includes(search);
  });
  const offset = Math.max(query.offset ?? 0, 0);
  const limit = Math.min(Math.max(query.limit ?? 40, 1), 100);
  return { total: matched.length, actions: matched.slice(offset, offset + limit) };
}

export async function invokeAction(runtime: Runtime, input: InvokeInput, options: InvokeOptions): Promise<InvokeResult> {
  const action = visibleActions(runtime.actions, runtime.actor).find((candidate) => candidate.id === input.actionId);
  if (!action) {
    throw new InvokeError(`Action ${input.actionId} is not available to this ${runtime.actor.tier} ${runtime.actor.credential}`);
  }
  if (runtime.readOnly && action.method !== 'GET') {
    throw new InvokeError(`Action ${action.id} is ${action.method}; this server is read-only (HOPE_MCP_READONLY)`);
  }
  if (options.kind === 'read' && action.method !== 'GET') {
    throw new InvokeError(`Action ${action.id} is ${action.method}; call it with hope_write`);
  }
  if (options.kind === 'write' && action.method === 'GET') {
    throw new InvokeError(`Action ${action.id} is GET; call it with hope_read`);
  }
  if (action.requiresIfMatch && !input.ifMatch) {
    throw new InvokeError(`Action ${action.id} requires ifMatch (the row _version, sent as If-Match)`);
  }
  if (input.body !== undefined && action.method === 'GET') {
    throw new InvokeError(`Action ${action.id} does not accept a body`);
  }

  const path = fillPath(action.path, input.pathParams);
  const requestId = randomUUID();
  const started = Date.now();
  let status: number | null = null;
  try {
    const response = await runtime.gateway.request(
      { method: action.method, path, query: input.query, body: input.body, ifMatch: input.ifMatch, requestId },
      options.signal,
    );
    status = response.status;
    return toResult(action.id, response);
  } finally {
    (runtime.audit ?? stderrAudit)({ actionId: action.id, method: action.method, status, requestId, durationMs: Date.now() - started });
  }
}

function toResult(actionId: string, response: GatewayResponse): InvokeResult {
  const ok = response.status >= 200 && response.status < 300;
  return {
    ok,
    status: response.status,
    actionId,
    body: response.body,
    truncated: response.truncated,
    requestId: response.requestId,
    ...(ok ? {} : { message: `HOPE returned HTTP ${response.status}` }),
  };
}

export function describeActor(runtime: Runtime): {
  actorTier: Actor['tier'];
  credential: Actor['credential'];
  tenantId: string | null;
  scopes: string[];
  readOnly: boolean;
  actionCount: number;
  platformActionCount: number;
  tenantActionCount: number;
} {
  const actions = callableActions(runtime);
  return {
    actorTier: runtime.actor.tier,
    credential: runtime.actor.credential,
    tenantId: runtime.actor.tenantId,
    scopes: runtime.actor.scopes,
    readOnly: runtime.readOnly,
    actionCount: actions.length,
    platformActionCount: actions.filter((action) => action.tier === 'platform').length,
    tenantActionCount: actions.filter((action) => action.tier === 'tenant').length,
  };
}

/**
 * Exchange a service-account secret, or adopt the declared API-key scopes,
 * and refuse a tenant-admin session that is still bound to the SYSTEM tenant.
 */
export async function openRuntime(
  config: Config,
  catalog: readonly HopeAction[],
  fetchImpl: typeof fetch = fetch,
  options: { audit?: AuditSink } = {},
): Promise<Runtime> {
  const actions = applyActionPolicy(catalog, config);
  const gatewayOptions = { timeoutMs: config.timeoutMs };
  const shared = { actions, readOnly: config.readOnly, ...(options.audit ? { audit: options.audit } : {}) };

  if (config.credential === 'service-account') {
    const account = config.serviceAccount;
    if (!account) throw new GatewayError('Service-account config is missing');
    const session = new ServiceAccountSession(config.baseUrl, account, fetchImpl, {
      actorTier: config.actorTier,
      timeoutMs: config.timeoutMs,
    });
    const token = await session.authenticate();
    const actor: Actor = {
      tier: config.actorTier,
      credential: 'service-account',
      scopes: token.scopes,
      tenantId: token.tenantId,
    };
    return { actor, gateway: new HopeGateway(config.baseUrl, fetchImpl, session, gatewayOptions), ...shared };
  }

  const apiKey = config.apiKey;
  if (!apiKey) throw new GatewayError('API-key config is missing');
  const actor: Actor = {
    tier: config.actorTier,
    credential: 'api-key',
    scopes: apiKey.scopes,
    tenantId: apiKey.tenantId ?? null,
  };
  const headers: Record<string, string> = { 'X-API-Key': apiKey.apiKey };
  if (apiKey.tenantId) headers['X-Tenant-Id'] = apiKey.tenantId;
  return { actor, gateway: new HopeGateway(config.baseUrl, fetchImpl, apiKeyAuthorizer(headers), gatewayOptions), ...shared };
}
