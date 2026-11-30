import type { ActorTier, CredentialKind } from './catalog/types.js';

export const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
export const DEFAULT_BASE_URL = 'http://127.0.0.1:8868';
export const DEFAULT_MCP_HOST = '127.0.0.1';
export const DEFAULT_MCP_PORT = 8870;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_HTTP_TOKEN_LENGTH = 32;
const MAX_TIMEOUT_MS = 600_000;

export interface ServiceAccountConfig {
  clientId: string;
  clientSecret: string;
  workingTenantId?: string;
}

export interface ApiKeyConfig {
  apiKey: string;
  scopes: string[];
  tenantId?: string;
}

export interface Config {
  baseUrl: string;
  actorTier: ActorTier;
  credential: CredentialKind;
  serviceAccount?: ServiceAccountConfig;
  apiKey?: ApiKeyConfig;
  transport: 'stdio' | 'http';
  host: string;
  port: number;
  /** Static bearer the HTTP transport requires (`MCP_HTTP_TOKEN`). Always set when `transport` is http. */
  httpToken?: string;
  /** `Host` header values the HTTP transport accepts (DNS-rebinding protection). */
  allowedHosts: string[];
  /** `Origin` header values the HTTP transport accepts when a client sends one. */
  allowedOrigins: string[];
  /** `HOPE_MCP_READONLY`: only GET actions, and the write tool is not registered. */
  readOnly: boolean;
  /** `HOPE_MCP_ALLOW_ACTIONS`: action ids taken off the default deny list. */
  allowActions: string[];
  /** `HOPE_MCP_DENY_ACTIONS`: extra action ids to hide. An explicit deny wins over an allow. */
  denyActions: string[];
  /** `HOPE_MCP_TIMEOUT_MS`: timeout for each gateway fetch, the token exchange included. */
  timeoutMs: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required`);
  return value;
}

function parseList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** `localhost`, 127.0.0.0/8 and `::1` (not `*.localhost`: a resolver may send it off-host). Brackets around an IPv6 literal are accepted. */
export function isLoopbackHost(host: string): boolean {
  const bare = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1');
  if (bare === 'localhost') return true;
  if (bare === '::1' || bare === '0:0:0:0:0:0:0:1') return true;
  return /^127(\.\d{1,3}){3}$/.test(bare);
}

function parseBaseUrl(raw: string | undefined): string {
  const value = (raw?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('HOPE_API_BASE_URL must be an absolute http(s) URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ConfigError('HOPE_API_BASE_URL must use https (http is accepted for a loopback gateway only)');
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new ConfigError('HOPE_API_BASE_URL must use https for a non-loopback gateway; the credential would travel in clear text');
  }
  return value;
}

function parseBoolean(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return false;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new ConfigError(`${name} must be true, false, 1 or 0`);
}

function parseTimeout(raw: string | undefined): number {
  if (!raw?.trim()) return DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
    throw new ConfigError(`HOPE_MCP_TIMEOUT_MS must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
  }
  return value;
}

function parseHttpToken(env: NodeJS.ProcessEnv, transport: 'stdio' | 'http', host: string): string | undefined {
  const token = env.MCP_HTTP_TOKEN?.trim();
  if (transport !== 'http') return token || undefined;
  if (!token) {
    const where = isLoopbackHost(host) ? '' : ` MCP_HOST ${host} is not loopback, so any host on the network could call it.`;
    throw new ConfigError(`MCP_HTTP_TOKEN is required when MCP_TRANSPORT is http.${where}`);
  }
  if (token.length < MIN_HTTP_TOKEN_LENGTH) {
    throw new ConfigError(`MCP_HTTP_TOKEN must be at least ${MIN_HTTP_TOKEN_LENGTH} characters`);
  }
  return token;
}

function hostPort(host: string, port: number): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]:${port}` : `${host}:${port}`;
}

function defaultAllowedHosts(host: string, port: number): string[] {
  const hosts = ['127.0.0.1', 'localhost', '[::1]'].map((name) => hostPort(name, port));
  const wildcard = host === '0.0.0.0' || host === '::' || host === '[::]';
  if (!wildcard) hosts.push(hostPort(host, port));
  return [...new Set(hosts)];
}

function defaultAllowedOrigins(port: number): string[] {
  return ['127.0.0.1', 'localhost', '[::1]'].map((name) => `http://${hostPort(name, port)}`);
}

function parseScopes(raw: string): string[] {
  const scopes = raw
    .split(',')
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  if (scopes.length === 0) throw new ConfigError('HOPE_API_KEY_SCOPES must list at least one scope');
  return scopes;
}

/**
 * Read the process environment. The two credential classes are mutually
 * exclusive: the gateway rejects a request that presents both, so this
 * process refuses to start when both are set.
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const mode = required(env, 'HOPE_AUTH_MODE');
  if (mode !== 'service-account' && mode !== 'api-key') {
    throw new ConfigError('HOPE_AUTH_MODE must be service-account or api-key');
  }

  const tier = required(env, 'HOPE_ACTOR_TIER');
  if (tier !== 'platform-admin' && tier !== 'tenant-admin') {
    throw new ConfigError('HOPE_ACTOR_TIER must be platform-admin or tenant-admin');
  }

  const hasApiKey = Boolean(env.HOPE_API_KEY?.trim());
  const hasServiceSecret = Boolean(env.HOPE_SVC_CLIENT_SECRET?.trim());
  if (mode === 'service-account' && hasApiKey) {
    throw new ConfigError('HOPE_API_KEY is set but HOPE_AUTH_MODE is service-account. Unset one of them.');
  }
  if (mode === 'api-key' && hasServiceSecret) {
    throw new ConfigError('HOPE_SVC_CLIENT_SECRET is set but HOPE_AUTH_MODE is api-key. Unset one of them.');
  }

  const transport = env.MCP_TRANSPORT?.trim() || 'stdio';
  if (transport !== 'stdio' && transport !== 'http') {
    throw new ConfigError('MCP_TRANSPORT must be stdio or http');
  }

  const port = env.MCP_PORT?.trim() ? Number(env.MCP_PORT) : DEFAULT_MCP_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('MCP_PORT must be an integer from 1 to 65535');
  }

  const host = env.MCP_HOST?.trim() || DEFAULT_MCP_HOST;
  const allowedHosts = parseList(env.MCP_ALLOWED_HOSTS);
  const allowedOrigins = parseList(env.MCP_ALLOWED_ORIGINS);
  const httpToken = parseHttpToken(env, transport, host);

  const config: Config = {
    baseUrl: parseBaseUrl(env.HOPE_API_BASE_URL),
    actorTier: tier,
    credential: mode,
    transport,
    host,
    port,
    ...(httpToken ? { httpToken } : {}),
    allowedHosts: allowedHosts.length > 0 ? allowedHosts : defaultAllowedHosts(host, port),
    allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : defaultAllowedOrigins(port),
    readOnly: parseBoolean(env, 'HOPE_MCP_READONLY'),
    allowActions: parseList(env.HOPE_MCP_ALLOW_ACTIONS),
    denyActions: parseList(env.HOPE_MCP_DENY_ACTIONS),
    timeoutMs: parseTimeout(env.HOPE_MCP_TIMEOUT_MS),
  };

  if (mode === 'service-account') {
    const workingTenantId = env.HOPE_WORKING_TENANT_ID?.trim();
    config.serviceAccount = {
      clientId: required(env, 'HOPE_SVC_CLIENT_ID'),
      clientSecret: required(env, 'HOPE_SVC_CLIENT_SECRET'),
      ...(workingTenantId ? { workingTenantId } : {}),
    };
  } else {
    const tenantId = env.HOPE_TENANT_ID?.trim();
    config.apiKey = {
      apiKey: required(env, 'HOPE_API_KEY'),
      scopes: parseScopes(required(env, 'HOPE_API_KEY_SCOPES')),
      ...(tenantId ? { tenantId } : {}),
    };
  }

  return config;
}
