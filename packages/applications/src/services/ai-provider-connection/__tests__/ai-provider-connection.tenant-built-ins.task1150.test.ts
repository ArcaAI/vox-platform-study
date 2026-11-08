/**
 * TASK-1150 AC-35 — a tenant admin SEES the platform's built-in services, and nothing about them.
 *
 * TASK-932 R-12 made a tenant list return the tenant's own rows only, so the console could not show
 * "these services are managed by the platform". The list now appends the SYSTEM built-in engines,
 * projected to the three facts a tenant may know: which service, its label, and whether it is on.
 * No URL, no key state, no extras, no ceilings. Single-row reads and every write stay refused.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { withTask958Lookups } from './task958-repo-lookups';

const TENANT = 'tenant-abc';
const SECRET_URL = 'http://hope-vllm.internal:8000/v1';

function row(overrides: Record<string, unknown> = {}) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'vllm',
    baseUrl: SECRET_URL,
    enabled: true,
    extraJson: { modelPath: '/models/internal-weights' },
    maxConcurrent: 8,
    rpmLimit: 600,
    ...overrides,
  } as never);
}

function makeService(rows: Record<string, ReturnType<typeof row>>, roles: string[] = []) {
  const repo = withTask958Lookups({
    findByTenantIdAndService: vi.fn(async (service: string, tenantId: string) =>
      Object.entries(rows)
        .filter(([key]) => key.startsWith(`${tenantId}:${service}:`))
        .map(([, value]) => value),
    ),
    findByTenantServiceProvider: vi.fn(async (service: string, provider: string, tenantId: string) => rows[`${tenantId}:${service}:${provider}`] ?? null),
    create: vi.fn(),
    updateWithVersion: vi.fn(),
    softDelete: vi.fn(),
  });
  const cls = { get: vi.fn((k: string) => (k === 'user' ? { id: 'u1', roles } : k === 'tenantId' ? TENANT : undefined)) };
  const svc = new AiProviderConnectionService(
    repo as any,
    { baseClient: {} } as any,
    { emit: vi.fn() } as any,
    cls as any,
    { encrypt: vi.fn(), decrypt: vi.fn(), supportsTransit: vi.fn(() => true), getSecretOptional: vi.fn() } as any,
    { isFeatureEnabled: vi.fn(async () => true), assertQuantityQuota: vi.fn() } as any,
    undefined,
    undefined,
    { getValueWithDefault: vi.fn((_key: string, fallback: unknown) => fallback) } as any,
  );
  return { svc, repo };
}

const systemKey = (service: string, provider: string) => `${SYSTEM_TENANT_ID}:${service}:${provider}`;

describe('tenant list appends the platform built-in services, masked (AC-35)', () => {
  it('lists the built-in llm engines with a platform marker and nothing else', async () => {
    const { svc } = makeService({
      [systemKey('llm', 'vllm')]: row(),
      [systemKey('llm', 'ollama')]: row({ provider: 'ollama', enabled: false }),
    });

    const res = await svc.list('llm', TENANT);

    expect(res.map((r) => r.provider).sort()).toEqual(['ollama', 'vllm']);
    const vllm = res.find((r) => r.provider === 'vllm')!;
    expect(vllm).toMatchObject({
      managedBy: 'platform',
      service: 'llm',
      enabled: true,
      baseUrl: null,
      region: null,
      apiVersion: null,
      deploymentName: null,
      hasKey: false,
      keyVersion: null,
      extraJson: null,
      maxConcurrent: null,
      rpmLimit: null,
      tpmLimit: null,
      timeoutS: null,
    });
    expect(res.find((r) => r.provider === 'ollama')!.enabled).toBe(false);
  });

  it('leaks neither the endpoint, the extras nor a ceiling anywhere in the payload', async () => {
    const { svc } = makeService({ [systemKey('llm', 'vllm')]: row() });
    const json = JSON.stringify(await svc.list('llm', TENANT));
    // TASK-1166 — the HOST, not the bare word: `hope-vllm` is now also the presented provider type id.
    expect(json).not.toContain('hope-vllm.internal');
    expect(json).not.toContain('internal-weights');
    expect(json).not.toContain('600');
  });

  it('keeps the tenant’s own rows unmasked and before the built-ins', async () => {
    const own = row({ tenantId: TENANT, provider: 'openai-compatible', slug: 'lab', baseUrl: 'https://llm.example.org/v1', extraJson: { authMode: 'none' } });
    const { svc } = makeService({ [`${TENANT}:llm:lab`]: own, [systemKey('llm', 'vllm')]: row() });

    const res = await svc.list('llm', TENANT);

    expect(res.map((r) => r.provider)).toEqual(['openai-compatible', 'vllm']);
    expect(res[0]!.baseUrl).toBe('https://llm.example.org/v1');
    expect(res[0]!.managedBy).toBeUndefined();
  });

  it('does not list platform cloud accounts, which are the platform-defaults route’s business', async () => {
    const { svc } = makeService({ [systemKey('llm', 'azure')]: row({ provider: 'azure', baseUrl: 'https://x.openai.azure.com' }) });
    expect(await svc.list('llm', TENANT)).toEqual([]);
  });

  it('lists the speech built-ins for stt and tts', async () => {
    const { svc } = makeService({
      [systemKey('stt', 'vllm')]: row({ service: 'stt' }),
      [systemKey('tts', 'kokoro')]: row({ service: 'tts', provider: 'kokoro', baseUrl: null }),
      [systemKey('tts', 'indic_parler')]: row({ service: 'tts', provider: 'indic_parler', baseUrl: null }),
    });
    expect((await svc.list('stt', TENANT)).map((r) => r.provider)).toEqual(['vllm']);
    expect((await svc.list('tts', TENANT)).map((r) => r.provider).sort()).toEqual(['indic_parler', 'kokoro']);
  });

  it('shows the lm-studio engine once when both spellings are stored', async () => {
    const { svc } = makeService({
      [systemKey('llm', 'lm-studio')]: row({ provider: 'lm-studio' }),
      [systemKey('llm', 'lmstudio')]: row({ provider: 'lmstudio' }),
    });
    expect((await svc.list('llm', TENANT)).map((r) => r.provider)).toEqual(['lm-studio']);
  });

  it('adds nothing for embeddings or the other platform planes', async () => {
    const { svc } = makeService({
      [systemKey('embeddings', 'tei-embed')]: row({ service: 'embeddings', provider: 'tei-embed' }),
      [systemKey('rerank', 'tei')]: row({ service: 'rerank', provider: 'tei' }),
    });
    expect(await svc.list('embeddings', TENANT)).toEqual([]);
    expect(await svc.list('rerank', TENANT)).toEqual([]);
  });

  it('leaves the platform tier’s own list as it was: complete, unmasked, no marker', async () => {
    const { svc } = makeService({ [systemKey('llm', 'vllm')]: row() }, ['SUPER_ADMIN']);
    const res = await svc.list('llm', SYSTEM_TENANT_ID);
    expect(res).toHaveLength(1);
    expect(res[0]!.baseUrl).toBe(SECRET_URL);
    expect(res[0]!.managedBy).toBeUndefined();
  });

  it('still refuses a single-row read and every write of a built-in', async () => {
    const { svc } = makeService({ [systemKey('llm', 'vllm')]: row() });
    await expect(svc.getRow('llm', 'vllm', TENANT)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.upsertRow('llm', 'vllm', { baseUrl: 'https://a.example.org/v1', expectedVersion: 0 } as never, TENANT)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(svc.deleteRow('llm', 'vllm', TENANT)).rejects.toThrow();
  });
});
