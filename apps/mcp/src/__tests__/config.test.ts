import { describe, expect, it } from 'vitest';

import { ConfigError, DEFAULT_TIMEOUT_MS, loadConfig } from '../config.js';

const TOKEN = 't'.repeat(40);

function serviceEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    HOPE_AUTH_MODE: 'service-account',
    HOPE_ACTOR_TIER: 'platform-admin',
    HOPE_SVC_CLIENT_ID: 'hope_svc_abc',
    HOPE_SVC_CLIENT_SECRET: 's'.repeat(32),
    ...extra,
  };
}

describe('HTTP transport config', () => {
  it('AC-3: refuses a non-loopback MCP_HOST with no bearer token', () => {
    expect(() => loadConfig(serviceEnv({ MCP_TRANSPORT: 'http', MCP_HOST: '0.0.0.0' }))).toThrow(ConfigError);
    expect(() => loadConfig(serviceEnv({ MCP_TRANSPORT: 'http', MCP_HOST: '10.0.0.5' }))).toThrow(/MCP_HTTP_TOKEN/);
  });

  it('requires a bearer token for HTTP on loopback too, and a long one', () => {
    expect(() => loadConfig(serviceEnv({ MCP_TRANSPORT: 'http' }))).toThrow(/MCP_HTTP_TOKEN/);
    expect(() => loadConfig(serviceEnv({ MCP_TRANSPORT: 'http', MCP_HTTP_TOKEN: 'short' }))).toThrow(/at least 32/);
    const config = loadConfig(serviceEnv({ MCP_TRANSPORT: 'http', MCP_HOST: '0.0.0.0', MCP_HTTP_TOKEN: TOKEN, MCP_ALLOWED_HOSTS: 'mcp.internal:8870' }));
    expect(config.httpToken).toBe(TOKEN);
    expect(config.allowedHosts).toEqual(['mcp.internal:8870']);
  });

  it('stdio does not need a bearer token', () => {
    expect(loadConfig(serviceEnv()).httpToken).toBeUndefined();
  });

  it('AC-2: defaults the allowed Host and Origin lists to loopback forms of the port', () => {
    const config = loadConfig(serviceEnv({ MCP_TRANSPORT: 'http', MCP_HTTP_TOKEN: TOKEN, MCP_PORT: '9001' }));
    expect(config.allowedHosts).toEqual(expect.arrayContaining(['127.0.0.1:9001', 'localhost:9001', '[::1]:9001']));
    expect(config.allowedOrigins).toEqual(expect.arrayContaining(['http://127.0.0.1:9001', 'http://localhost:9001', 'http://[::1]:9001']));
    const custom = loadConfig(
      serviceEnv({ MCP_TRANSPORT: 'http', MCP_HTTP_TOKEN: TOKEN, MCP_ALLOWED_ORIGINS: 'https://agent.example, https://b.example' }),
    );
    expect(custom.allowedOrigins).toEqual(['https://agent.example', 'https://b.example']);
  });
});

describe('gateway base URL', () => {
  it('AC-9: refuses plain http to a non-loopback gateway', () => {
    expect(() => loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'http://api.hope.example' }))).toThrow(ConfigError);
    expect(() => loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'http://10.1.2.3:8868' }))).toThrow(/https/);
    expect(() => loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'ftp://127.0.0.1' }))).toThrow(ConfigError);
    expect(() => loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'not a url' }))).toThrow(ConfigError);
    expect(() => loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'http://api.localhost:8868' }))).toThrow(/https/);
  });

  it('accepts https anywhere and http on loopback', () => {
    expect(loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'https://api.hope.example/' })).baseUrl).toBe('https://api.hope.example');
    expect(loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'http://localhost:8868' })).baseUrl).toBe('http://localhost:8868');
    expect(loadConfig(serviceEnv({ HOPE_API_BASE_URL: 'http://[::1]:8868' })).baseUrl).toBe('http://[::1]:8868');
  });
});

describe('OD-3 env policy', () => {
  it('parses read-only mode, the action lists and the timeout', () => {
    const defaults = loadConfig(serviceEnv());
    expect(defaults.readOnly).toBe(false);
    expect(defaults.allowActions).toEqual([]);
    expect(defaults.denyActions).toEqual([]);
    expect(defaults.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);

    const config = loadConfig(
      serviceEnv({
        HOPE_MCP_READONLY: 'true',
        HOPE_MCP_ALLOW_ACTIONS: 'post_admin_api_keys, ',
        HOPE_MCP_DENY_ACTIONS: 'delete_admin_agents_id,post_admin_queues',
        HOPE_MCP_TIMEOUT_MS: '5000',
      }),
    );
    expect(config.readOnly).toBe(true);
    expect(config.allowActions).toEqual(['post_admin_api_keys']);
    expect(config.denyActions).toEqual(['delete_admin_agents_id', 'post_admin_queues']);
    expect(config.timeoutMs).toBe(5000);
  });

  it('rejects malformed values', () => {
    expect(() => loadConfig(serviceEnv({ HOPE_MCP_READONLY: 'yes please' }))).toThrow(/HOPE_MCP_READONLY/);
    expect(() => loadConfig(serviceEnv({ HOPE_MCP_TIMEOUT_MS: '0' }))).toThrow(/HOPE_MCP_TIMEOUT_MS/);
    expect(() => loadConfig(serviceEnv({ HOPE_MCP_TIMEOUT_MS: 'soon' }))).toThrow(/HOPE_MCP_TIMEOUT_MS/);
  });
});
