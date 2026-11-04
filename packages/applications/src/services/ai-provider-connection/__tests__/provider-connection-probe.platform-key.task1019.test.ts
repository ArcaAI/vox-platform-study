/**
 * A tenant's "Test connection" may fall back to the PLATFORM row's stored key
 * (the tenant has no row of its own). That key must only ever be presented to
 * the endpoint the platform admin stored — never to a host the tenant names in
 * the request body — and a platform-only service is invisible to a tenant here
 * exactly as it is on the read route (404).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderConnectionProbe } from '../provider-connection-probe';
import { CONNECTION_ERROR_CODES } from '../constants';

// TASK-1150 — a tenant target is now judged by resolved address and reached by `pinnedRequest`.
// Neither is this suite's subject: DNS answers public, and the pinned request is delegated to the
// `fetch` double each test already stubs, so what these tests assert about a request still holds.
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => [{ address: hostname === 'localhost' ? '127.0.0.1' : '203.0.113.10', family: 4 }]),
}));
vi.mock('../../../common/egress/pinned-request', () => ({
  pinnedRequest: (target: URL, init: RequestInit) => (globalThis.fetch as unknown as (u: URL, i: RequestInit) => Promise<unknown>)(target, init),
}));

const TENANT = 'tenant-abc';

function connections(rows: Record<string, any> = {}) {
  return {
    assertResolvable: vi.fn(),
    findRow: vi.fn(async (_svc: string, _slug: string, tenantId: string) => rows[tenantId] ?? null),
    findDefaultRow: vi.fn(async (_svc: string, _provider: string, tenantId: string) => rows[tenantId] ?? null),
  };
}

function platformRow(service: string, provider: string, baseUrl: string | null, region: string | null = null) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service,
    provider,
    baseUrl,
    region,
    enabled: true,
    encryptedApiKey: Buffer.from('vault:v1:cipher', 'utf8'),
    keyVersion: 1,
  } as any);
}

const secrets = { decrypt: vi.fn(async () => Buffer.from('platform-secret', 'utf8')), supportsTransit: vi.fn(() => true) };

describe('ProviderConnectionProbe — the platform key never leaves for a tenant-chosen host', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('S1: tenant, no own row, body baseUrl → 400 and neither decrypt nor fetch happens', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const probe = new ProviderConnectionProbe(
      connections({ [SYSTEM_TENANT_ID]: platformRow('llm', 'openai', 'https://api.openai.com/v1') }) as any,
      secrets as any,
    );

    const call = probe.test('llm', 'openai', TENANT, { baseUrl: 'https://attacker.example' });

    await expect(call).rejects.toBeInstanceOf(BadRequestException);
    await expect(call).rejects.toMatchObject({ response: { code: CONNECTION_ERROR_CODES.PLATFORM_KEY_ENDPOINT_LOCKED } });
    expect(secrets.decrypt).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('S1b: a body region cannot redirect the platform key either (region is interpolated into the host)', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const row = platformRow('stt', 'azure-speech', null, 'eastus');
    const probe = new ProviderConnectionProbe(connections({ [SYSTEM_TENANT_ID]: row }) as any, secrets as any);

    await expect(probe.test('stt', 'azure-speech', TENANT, { region: 'attacker.example#' })).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // Final review C2: `apiKey: null` (IsOptional skips null) and a whitespace key
  // (passes MinLength) both CLEAN to "no key", so the platform key would be used —
  // the endpoint lock must follow the cleaned key, not `=== undefined`.
  for (const [label, apiKey] of [
    ['null', null],
    ['whitespace', '   '],
    ['tab-only', '\t'],
  ] as const) {
    it(`S1c: a ${label} apiKey does not unlock the endpoint — 400, no decrypt, no fetch`, async () => {
      const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
      vi.stubGlobal('fetch', fetchSpy);
      const probe = new ProviderConnectionProbe(
        connections({ [SYSTEM_TENANT_ID]: platformRow('llm', 'openai', 'https://api.openai.com/v1') }) as any,
        secrets as any,
      );

      const call = probe.test('llm', 'openai', TENANT, { apiKey: apiKey as any, baseUrl: 'https://attacker.example' });

      await expect(call).rejects.toMatchObject({ response: { code: CONNECTION_ERROR_CODES.PLATFORM_KEY_ENDPOINT_LOCKED } });
      expect(secrets.decrypt).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  }

  it('S1d: a null apiKey restating the platform endpoint probes on the platform key — and says so (source: platform)', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const probe = new ProviderConnectionProbe(
      connections({ [SYSTEM_TENANT_ID]: platformRow('llm', 'openai', 'https://api.openai.com/v1') }) as any,
      secrets as any,
    );

    const res = await probe.test('llm', 'openai', TENANT, { apiKey: null as any, baseUrl: 'https://api.openai.com/v1' });

    expect(secrets.decrypt).toHaveBeenCalledTimes(1);
    expect(String((fetchSpy.mock.calls[0] as any)[0])).toBe('https://api.openai.com/v1/models');
    expect(res.source).toBe('platform');
  });

  it('S2: tenant, no own row, no endpoint in the body → probes the STORED platform endpoint', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const probe = new ProviderConnectionProbe(
      connections({ [SYSTEM_TENANT_ID]: platformRow('llm', 'openai', 'https://api.openai.com/v1') }) as any,
      secrets as any,
    );

    const res = await probe.test('llm', 'openai', TENANT, {});

    expect(res.source).toBe('platform');
    expect(String((fetchSpy.mock.calls[0] as any)[0])).toBe('https://api.openai.com/v1/models');
  });

  it('S3: a platform-only service is 404 for a tenant — before any row is read', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const conns = connections({ [SYSTEM_TENANT_ID]: platformRow('model-registry', 'huggingface', null) });
    const probe = new ProviderConnectionProbe(conns as any, secrets as any);

    await expect(probe.test('model-registry', 'huggingface', TENANT, {})).rejects.toBeInstanceOf(NotFoundException);
    expect(conns.findDefaultRow).not.toHaveBeenCalled();
    expect(secrets.decrypt).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('S4: the platform admin (SYSTEM scope) may still probe its own row at any endpoint', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const probe = new ProviderConnectionProbe(
      connections({ [SYSTEM_TENANT_ID]: platformRow('model-registry', 'huggingface', null) }) as any,
      secrets as any,
    );

    const res = await probe.test('model-registry', 'huggingface', SYSTEM_TENANT_ID, { baseUrl: 'http://hf-mirror.internal' });

    expect(res.ok).toBe(true);
    expect(String((fetchSpy.mock.calls[0] as any)[0])).toBe('http://hf-mirror.internal/api/whoami-v2');
  });

  it('a tenant testing a key it supplies itself may still name its own https endpoint', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const probe = new ProviderConnectionProbe(
      connections({ [SYSTEM_TENANT_ID]: platformRow('llm', 'openai', 'https://api.openai.com/v1') }) as any,
      secrets as any,
    );

    const res = await probe.test('llm', 'openai', TENANT, { apiKey: 'sk-own', baseUrl: 'https://proxy.example/v1' });

    expect(res.ok).toBe(true);
    expect(secrets.decrypt).not.toHaveBeenCalled();
  });
});
