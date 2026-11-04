/**
 * TASK-1150 AC-11 — Test connection on a tenant's own endpoint: introspect where it can, and never
 * call anything that could load a model. Every request goes through the pinned client.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderConnectionProbe } from '../provider-connection-probe';
import { pinnedRequest } from '../../../common/egress/pinned-request';

const dns = vi.hoisted(() => ({ answers: {} as Record<string, string[]> }));

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    const answers = dns.answers[hostname];
    if (!answers) throw new Error('ENOTFOUND');
    return answers.map((address) => ({ address, family: 4 }));
  }),
}));
vi.mock('../../../common/egress/pinned-request', () => ({ pinnedRequest: vi.fn() }));

const TENANT = 'tenant-abc';
const ID = 'openai-compatible';
const BASE = 'https://inference.hospital.example.com/v1';
const pinned = vi.mocked(pinnedRequest);
const answer = (status: number, body: unknown = null) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;

const secrets = { decrypt: vi.fn(async () => Buffer.from('stored-key', 'utf8')), supportsTransit: vi.fn(() => true) };

function makeProbe(row: unknown = null, over: Record<string, unknown> = {}) {
  const connections = {
    assertResolvable: vi.fn(),
    findRow: vi.fn(async () => row),
    findDefaultRow: vi.fn(async () => null),
    prepareSelfHostProbe: vi.fn(async () => [] as string[]),
    ...over,
  };
  return { probe: new ProviderConnectionProbe(connections as any, secrets as any), connections };
}

function makeRow(extraJson: Record<string, unknown> | null = null) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: '11111111-1111-1111-1111-111111111111',
    service: 'llm',
    provider: ID,
    slug: 'hospital-gpu',
    baseUrl: BASE,
    enabled: true,
    encryptedApiKey: Buffer.from('vault:v3:cipher', 'utf8'),
    keyVersion: 3,
    extraJson,
    defaultForProvider: ID,
  } as any);
}

const urls = () => pinned.mock.calls.map(([target]) => String(target));
const route = (routes: Record<string, unknown>) =>
  pinned.mockImplementation(async (target: URL) => {
    const hit = routes[target.pathname];
    return hit === undefined ? answer(404) : (hit as any);
  });

beforeEach(() => {
  vi.clearAllMocks();
  dns.answers = { 'inference.hospital.example.com': ['203.0.113.30'], 'gpu.internal.example.com': ['10.20.0.5'] };
});

describe('/models', () => {
  it('a typed key is sent as a bearer, and the ids come back', async () => {
    route({ '/v1/models': answer(200, { data: [{ id: 'llama-3' }, { id: 'whisper' }] }) });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res).toMatchObject({ ok: true, probe: 'auth', discoveredModels: ['llama-3', 'whisper'] });
    expect(pinned.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer k' });
    expect(pinned.mock.calls[0][2]).toEqual(['203.0.113.30']);
  });

  it('authMode none sends no Authorization, for a saved row and for a body', async () => {
    route({ '/v1/models': answer(200, { data: [{ id: 'llama-3' }] }) });
    const saved = await makeProbe(makeRow({ authMode: 'none' })).probe.test('llm', 'hospital-gpu', TENANT, {});
    expect(saved).toMatchObject({ ok: true, probe: 'reachability', discoveredModels: ['llama-3'] });
    expect(secrets.decrypt).not.toHaveBeenCalled();
    for (const call of pinned.mock.calls) expect(call[1].headers ?? {}).not.toHaveProperty('Authorization');

    pinned.mockClear();
    await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, baseUrl: BASE, authMode: 'none' });
    for (const call of pinned.mock.calls) expect(call[1].headers ?? {}).not.toHaveProperty('Authorization');
  });

  it('a saved bearer row uses its stored key', async () => {
    route({ '/v1/models': answer(200, { data: [{ id: 'llama-3' }] }) });
    await makeProbe(makeRow()).probe.test('llm', 'hospital-gpu', TENANT, {});
    expect(pinned.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer stored-key' });
  });

  it('bearer with no key says so', async () => {
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, baseUrl: BASE });
    expect(res.ok).toBe(false);
    expect(pinned).not.toHaveBeenCalled();
  });

  it('a 401 is a rejected key', async () => {
    route({ '/v1/models': answer(401) });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'bad', baseUrl: BASE });
    expect(res).toMatchObject({ ok: false, probe: 'auth' });
  });

  it.each([
    ['a 404', answer(404)],
    ['a non-standard body', answer(200, { models: ['x'] })],
  ])('%s gives ok, no list, and a reachability message: a save is never blocked', async (_label, response) => {
    pinned.mockResolvedValue(response);
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res.ok).toBe(true);
    expect(res.probe).toBe('reachability');
    expect(res.discoveredModels).toBeUndefined();
    expect(res.discoveredCapabilities).toBeUndefined();
    expect(pinned).toHaveBeenCalledTimes(1);
  });

  it('a 500 and an unreachable endpoint are failures', async () => {
    route({ '/v1/models': answer(500) });
    expect((await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE })).ok).toBe(false);
    pinned.mockRejectedValue(new Error('ECONNREFUSED'));
    expect((await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE })).ok).toBe(false);
  });

  it('a redirect fails the probe', async () => {
    route({ '/v1/models': answer(302) });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/redirect/);
  });
});

describe('best-effort extras', () => {
  it('LM Studio: max_context_length from /api/v0/models, at the root', async () => {
    route({
      '/v1/models': answer(200, { data: [{ id: 'llama-3' }, { id: 'nomic' }] }),
      '/api/v0/models': answer(200, { data: [{ id: 'llama-3', max_context_length: 8192, type: 'llm' }, { id: 'nomic', type: 'embeddings' }, { id: 'unlisted', max_context_length: 1 }] }),
    });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res.discoveredCapabilities).toEqual({
      'llama-3': { contextLength: 8192, engineCapabilities: ['llm'] },
      nomic: { engineCapabilities: ['embeddings'] },
    });
    expect(urls()).not.toContain('https://inference.hospital.example.com/api/show');
  });

  it('Ollama: POST /api/show per id, reading capabilities and context', async () => {
    route({
      '/v1/models': answer(200, { data: [{ id: 'gemma3' }] }),
      '/api/show': answer(200, { capabilities: ['completion', 'tools'], model_info: { 'gemma3.context_length': 32768, 'gemma3.block_count': 3 } }),
    });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res.discoveredCapabilities).toEqual({ gemma3: { contextLength: 32768, engineCapabilities: ['completion', 'tools'] } });
    const show = pinned.mock.calls.find(([target]) => target.pathname === '/api/show')!;
    expect(show[1].method).toBe('POST');
    expect(show[1].body).toBe(JSON.stringify({ model: 'gemma3' }));
    expect(show[1].headers).toMatchObject({ Authorization: 'Bearer k', 'Content-Type': 'application/json' });
    expect(show[2]).toEqual(['203.0.113.30']);
  });

  it('stops asking after the first model /api/show does not answer for', async () => {
    route({ '/v1/models': answer(200, { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }) });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res.discoveredModels).toEqual(['a', 'b', 'c']);
    expect(res.discoveredCapabilities).toBeUndefined();
    expect(urls().filter((u) => u.endsWith('/api/show'))).toHaveLength(1);
  });

  it('a failing extra never fails the probe', async () => {
    pinned.mockImplementation(async (target: URL) => {
      if (target.pathname === '/v1/models') return answer(200, { data: [{ id: 'a' }] });
      throw new Error('boom');
    });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res).toMatchObject({ ok: true, discoveredModels: ['a'] });
  });

  it('never calls an inference route, on any answer', async () => {
    route({ '/v1/models': answer(200, { data: [{ id: 'a' }] }), '/api/show': answer(200, {}) });
    for (const service of ['llm', 'stt', 'tts'] as const) {
      await makeProbe().probe.test(service, 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    }
    for (const url of urls()) expect(url).not.toMatch(/chat|completions|transcriptions|speech|generate|embeddings/);
  });
});

describe('the guards', () => {
  it('a private host needs the tenant’s allow-list', async () => {
    const url = 'http://gpu.internal.example.com:8000/v1';
    await expect(makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: url })).rejects.toBeInstanceOf(BadRequestException);

    route({ '/v1/models': answer(200, { data: [{ id: 'a' }] }) });
    const allowed = makeProbe(null, { prepareSelfHostProbe: vi.fn(async () => ['gpu.internal.example.com']) });
    const res = await allowed.probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: url });
    expect(res.ok).toBe(true);
    expect(pinned.mock.calls[0][2]).toEqual(['10.20.0.5']);
  });

  it('the service’s refusal stands: vendor host, or availability off', async () => {
    const { probe, connections } = makeProbe(null, {
      prepareSelfHostProbe: vi.fn(async () => {
        throw new BadRequestException({ code: 'CONNECTION_CLOUD_VENDOR_HOST' });
      }),
    });
    await expect(probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE })).rejects.toBeInstanceOf(BadRequestException);
    expect(connections.prepareSelfHostProbe).toHaveBeenCalledWith(TENANT, BASE);
    expect(pinned).not.toHaveBeenCalled();
  });

  it('needs a URL', async () => {
    await expect(makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is a 404 for a service that may not hold it, and for SYSTEM', async () => {
    await expect(makeProbe().probe.test('vector', 'x', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE })).rejects.toBeInstanceOf(NotFoundException);
    await expect(makeProbe().probe.test('llm', ID, SYSTEM_TENANT_ID, { apiKey: 'k', baseUrl: BASE })).rejects.toBeInstanceOf(NotFoundException);
  });
});
