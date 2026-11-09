/**
 * TASK-1166 AC-B1 — `GET admin/providers/:service/:slug/discover`: the saved connection's `/v1/models`
 * listing, each id flagged `registered` (a model row already names it on this connection) or
 * `discovered`. Wraps the Test-connection probe; a SYSTEM self-hosted provider is probed in-cluster.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderConnectionProbe } from '../provider-connection-probe';

const ID = 'openai-compatible';
const BASE = 'http://llama-pool.hope.svc.cluster.local:8080/v1';

function systemRow(over: Record<string, unknown> = {}) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: ID,
    slug: 'llama-pool',
    providerType: 'hope-llama-cpp',
    baseUrl: BASE,
    enabled: true,
    extraJson: { authMode: 'none' },
    defaultForProvider: ID,
    ...over,
  } as any);
}

function makeProbe(row: unknown, registered: Array<{ id: string; wireModelId: string }> = []) {
  const connections = {
    assertResolvable: vi.fn(),
    findRow: vi.fn(async () => row),
    findDefaultRow: vi.fn(async () => null),
    prepareSelfHostProbe: vi.fn(async () => [] as string[]),
    registeredModelsOn: vi.fn(async () => registered),
  };
  return { probe: new ProviderConnectionProbe(connections as any, { decrypt: vi.fn(), supportsTransit: vi.fn(() => true) } as any), connections };
}

const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const listing = (ids: string[]) => ({ ok: true, status: 200, json: async () => ({ data: ids.map((id) => ({ id })) }) });

describe('AC-B1 — discover on a SYSTEM self-hosted provider', () => {
  it('lists the server ids, flagging the ones already registered on this connection', async () => {
    fetchMock.mockResolvedValue(listing(['qwen2.5-7b', 'llama-3.1-8b']));
    const row = systemRow();
    const { probe, connections } = makeProbe(row, [{ id: 'model-1', wireModelId: 'llama-3.1-8b' }]);

    const res = await probe.discover('llm', 'llama-pool', SYSTEM_TENANT_ID);

    expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/models`);
    expect(connections.registeredModelsOn).toHaveBeenCalledWith(row);
    expect(res).toMatchObject({ ok: true, connectionId: row.id, service: 'llm', slug: 'llama-pool', provider: ID, providerType: 'hope-llama-cpp' });
    expect(res.models).toEqual([
      { id: 'qwen2.5-7b', status: 'discovered', listed: true },
      { id: 'llama-3.1-8b', status: 'registered', listed: true, modelId: 'model-1' },
    ]);
  });

  it('keeps a registered id the server no longer lists, marked unlisted', async () => {
    fetchMock.mockResolvedValue(listing(['qwen2.5-7b']));
    const { probe } = makeProbe(systemRow(), [{ id: 'model-9', wireModelId: 'gone-model' }]);
    const res = await probe.discover('llm', 'llama-pool', SYSTEM_TENANT_ID);
    expect(res.models).toContainEqual({ id: 'gone-model', status: 'registered', listed: false, modelId: 'model-9' });
  });

  it('a provider with no /v1/models answers ok with an empty listing, so ids can be typed (AC-B3)', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => null });
    const { probe } = makeProbe(systemRow());
    const res = await probe.discover('llm', 'llama-pool', SYSTEM_TENANT_ID);
    expect(res).toMatchObject({ ok: true, models: [] });
  });

  it('an unreachable provider is reported, not thrown', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const { probe } = makeProbe(systemRow());
    const res = await probe.discover('llm', 'llama-pool', SYSTEM_TENANT_ID);
    expect(res.ok).toBe(false);
    expect(res.message).toContain('ECONNREFUSED');
  });

  it('a slug with no saved connection is a 404', async () => {
    const { probe } = makeProbe(null);
    await expect(probe.discover('llm', 'nothing-here', SYSTEM_TENANT_ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a legacy engine row is presented with its provider type', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const vllm = systemRow({ provider: 'vllm', slug: 'vllm', providerType: null, defaultForProvider: 'vllm', extraJson: null });
    const { probe } = makeProbe(vllm);
    const res = await probe.discover('llm', 'vllm', SYSTEM_TENANT_ID);
    expect(res.providerType).toBe('hope-vllm');
  });
});

describe('W3-M2 contract — the health sweep probes a saved SYSTEM openai-compatible row', () => {
  it('`test(service, slug, SYSTEM, {})` resolves the stored row (no 404) and probes its URL in-cluster', async () => {
    fetchMock.mockResolvedValue(listing(['qwen2.5-7b']));
    const { probe, connections } = makeProbe(systemRow());
    const res = await probe.test('llm', 'llama-pool', SYSTEM_TENANT_ID, {});
    expect(res).toMatchObject({ ok: true, source: 'platform', discoveredModels: ['qwen2.5-7b'] });
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${BASE}/models`);
    expect(connections.prepareSelfHostProbe).toHaveBeenCalledWith(SYSTEM_TENANT_ID);
  });

  it.each(['stt', 'tts'] as const)('%s rows resolve too', async (service) => {
    fetchMock.mockResolvedValue(listing(['m']));
    const { probe } = makeProbe(systemRow({ service }));
    await expect(probe.test(service, 'llama-pool', SYSTEM_TENANT_ID, {})).resolves.toMatchObject({ ok: true });
  });
});

describe('N-8 — discover on a built-in engine', () => {
  const engine = (provider: string, baseUrl: string, service = 'llm') =>
    AiProviderConnectionFactory.CreateAiProviderConnection({ tenantId: SYSTEM_TENANT_ID, service, provider, slug: provider, baseUrl, enabled: true, defaultForProvider: provider } as any);

  it('LM Studio: lists the server ids and flags the catalogue model as registered', async () => {
    fetchMock.mockResolvedValue(listing(['gemma-4-e2b-it-qat', 'minicheck']));
    const { probe } = makeProbe(engine('lm-studio', 'http://hope-lmstudio:1234/v1'), [{ id: 'model-1', wireModelId: 'gemma-4-e2b-it-qat' }]);

    const res = await probe.discover('llm', 'lm-studio', SYSTEM_TENANT_ID);

    expect(String(fetchMock.mock.calls[0][0])).toBe('http://hope-lmstudio:1234/v1/models');
    expect(res.ok).toBe(true);
    expect(res.models).toEqual([
      { id: 'gemma-4-e2b-it-qat', status: 'registered', listed: true, modelId: 'model-1' },
      { id: 'minicheck', status: 'discovered', listed: true },
    ]);
  });

  it.each([
    ['ollama', 'http://ollama:11434'],
    ['llama-cpp', 'http://hope-llama-cpp:8080/'],
  ])('%s: a base URL without /v1 still reads /v1/models', async (provider, baseUrl) => {
    fetchMock.mockResolvedValue(listing(['m']));
    const { probe } = makeProbe(engine(provider, baseUrl));
    const res = await probe.discover('llm', provider, SYSTEM_TENANT_ID);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${baseUrl.replace(/\/$/, '')}/v1/models`);
    expect(res.models).toEqual([{ id: 'm', status: 'discovered', listed: true }]);
  });

  it('vLLM speech-to-text lists its pool too', async () => {
    fetchMock.mockResolvedValue(listing(['asr']));
    const { probe } = makeProbe(engine('vllm', 'http://hope-vllm-asr:8867/v1', 'stt'));
    const res = await probe.discover('stt', 'vllm', SYSTEM_TENANT_ID);
    expect(res.models).toEqual([{ id: 'asr', status: 'discovered', listed: true }]);
  });

  it('an engine that answers without a listing stays reachable, as before', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => null });
    const { probe } = makeProbe(engine('lm-studio', 'http://hope-lmstudio:1234/v1'));
    const res = await probe.discover('llm', 'lm-studio', SYSTEM_TENANT_ID);
    expect(res.ok).toBe(true);
    expect(res.models).toEqual([]);
  });

  it('an engine answering 5xx is not ok', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, json: async () => null });
    const { probe } = makeProbe(engine('lm-studio', 'http://hope-lmstudio:1234/v1'));
    expect((await probe.discover('llm', 'lm-studio', SYSTEM_TENANT_ID)).ok).toBe(false);
  });
});

describe('re-check of N-8 — a registered model is only missing when the listing says so', () => {
  const lm = () =>
    AiProviderConnectionFactory.CreateAiProviderConnection({ tenantId: SYSTEM_TENANT_ID, service: 'llm', provider: 'lm-studio', slug: 'lm-studio', baseUrl: 'http://hope-lmstudio:1234/v1', enabled: true, defaultForProvider: 'lm-studio' } as any);

  it('a listed variant x@q4_0 counts as listing the registered x', async () => {
    fetchMock.mockResolvedValue(listing(['gemma-e4b@q4_0']));
    const { probe } = makeProbe(lm(), [{ id: 'model-1', wireModelId: 'gemma-e4b' }]);
    const res = await probe.discover('llm', 'lm-studio', SYSTEM_TENANT_ID);
    expect(res.models).toEqual([
      { id: 'gemma-e4b@q4_0', status: 'discovered', listed: true },
      { id: 'gemma-e4b', status: 'registered', listed: true, modelId: 'model-1' },
    ]);
  });

  it('a reachable server with no listing does not call a registered model missing', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => null });
    const { probe } = makeProbe(lm(), [{ id: 'model-1', wireModelId: 'whisper' }]);
    const res = await probe.discover('llm', 'lm-studio', SYSTEM_TENANT_ID);
    expect(res.models).toEqual([{ id: 'whisper', status: 'registered', listed: true, modelId: 'model-1' }]);
  });

  it('an unreachable server still leaves it unlisted', async () => {
    fetchMock.mockRejectedValue(new Error('fetch failed'));
    const { probe } = makeProbe(lm(), [{ id: 'model-1', wireModelId: 'whisper' }]);
    const res = await probe.discover('llm', 'lm-studio', SYSTEM_TENANT_ID);
    expect(res.models).toEqual([{ id: 'whisper', status: 'registered', listed: false, modelId: 'model-1' }]);
  });
});
