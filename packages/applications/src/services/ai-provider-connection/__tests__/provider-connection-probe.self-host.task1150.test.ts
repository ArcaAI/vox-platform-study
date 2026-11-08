/**
 * TASK-1150 AC-11 — Test connection on a tenant's own endpoint: introspect where it can, and never
 * call anything that could load a model. Every request goes through the pinned client.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AiProviderConnectionFactory } from '@arcaai/domains';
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

describe('OpenAI-wire only', () => {
  it('never sends an engine-native path (/api/show, /api/v0/models) to a tenant server, even when it would answer', async () => {
    route({
      '/v1/models': answer(200, { data: [{ id: 'llama-3' }] }),
      '/api/v0/models': answer(200, { data: [{ id: 'llama-3', max_context_length: 8192, type: 'llm' }] }),
      '/api/show': answer(200, { capabilities: ['completion'], model_info: { 'gemma3.context_length': 32768 } }),
    });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res).toMatchObject({ ok: true, discoveredModels: ['llama-3'] });
    expect(res.discoveredCapabilities).toBeUndefined();
    expect(urls()).toEqual(['https://inference.hospital.example.com/v1/models']);
  });

  it('an endpoint that answers only /models is a plain success', async () => {
    pinned.mockImplementation(async (target: URL) => {
      if (target.pathname === '/v1/models') return answer(200, { data: [{ id: 'a' }] });
      throw new Error('boom');
    });
    const res = await makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE });
    expect(res).toMatchObject({ ok: true, discoveredModels: ['a'] });
  });

  it('never calls an inference route, on any answer', async () => {
    route({ '/v1/models': answer(200, { data: [{ id: 'a' }] }) });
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

  it('the service’s refusal stands: availability off', async () => {
    const { probe, connections } = makeProbe(null, {
      prepareSelfHostProbe: vi.fn(async () => {
        throw new BadRequestException({ code: 'TENANT_SELF_HOSTED_INFERENCE_DISABLED' });
      }),
    });
    await expect(probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE })).rejects.toBeInstanceOf(BadRequestException);
    expect(connections.prepareSelfHostProbe).toHaveBeenCalledWith(TENANT);
    expect(pinned).not.toHaveBeenCalled();
  });

  it('needs a URL', async () => {
    await expect(makeProbe().probe.test('llm', 'hospital-gpu', TENANT, { provider: ID, apiKey: 'k' })).rejects.toBeInstanceOf(BadRequestException);
  });

  // TASK-1166 (OD-1) — SYSTEM may hold the provider on llm/stt/tts now, so a SYSTEM probe of it is no
  // longer a 404 (`provider-connection-probe.discover.task1166.test.ts`). A tenant on a service that
  // may not hold it still is.
  it('is a 404 for a service that may not hold it', async () => {
    await expect(makeProbe().probe.test('vector', 'x', TENANT, { provider: ID, apiKey: 'k', baseUrl: BASE })).rejects.toBeInstanceOf(NotFoundException);
  });
});
