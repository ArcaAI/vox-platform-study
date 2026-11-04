/**
 * SummaryService.callTextService — tenant TEXT fallback (`text.finalize.fallback`)
 *
 * `resolveTextFallbackWalk` was configurable in the admin UI but INERT on
 * this service's TEXT path. `callTextService` now applies it: on a provider-side
 * failure, walk the chain (TASK-1150, was exactly one retry); propagate the ORIGINAL
 * error when no fallback is configured, the fallback is the very pair that failed,
 * or every fallback attempt also fails. Driven through `generatePreSummary`, the path's one remaining caller
 * since the synchronous `generateSummary` was removed (TASK-1006).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { GUARDRAIL_BLOCKED_PROBLEM_TYPE } from '@arcaai/types';
import { SummaryService } from '../summary.service';

const createMockClsService = () => ({
  get: vi.fn().mockImplementation((key: string) => {
    if (key === 'tenantId') return 'tenant-1';
    if (key === 'user') return { id: 'user-1', firstName: 'Test', lastName: 'User' };
    return null;
  }),
  set: vi.fn(),
  run: vi.fn((callback: () => unknown) => callback()),
});

const createMockEventEmitter = () => ({ emit: vi.fn() });

const createMockContextItemRepository = () => ({
  findById: vi.fn(),
  findCaseNotes: vi.fn().mockResolvedValue([{ id: 'note-1', content: 'Prior case note.' }]),
  findTranscripts: vi.fn().mockResolvedValue([{ content: 'transcript text' }]),
  findSummaries: vi.fn(),
  findLatestModifiedSummary: vi.fn(),
  findLatestRawSummary: vi.fn(),
  findLatestPreSummary: vi.fn(),
  findLatestPreSummaryWithDecryptedContent: vi.fn().mockResolvedValue({ entity: null, plaintext: null }),
  create: vi.fn().mockResolvedValue({ id: 'ctx-new', content: 'S', createdAt: new Date(), updatedAt: new Date() }),
  update: vi.fn(),
  encryptContentIntoEntity: vi.fn().mockResolvedValue(undefined),
});

const createMockConsultationRepository = () => ({
  findById: vi.fn().mockResolvedValue({ id: 'c-1', tenantId: 'tenant-1' }),
  update: vi.fn(),
});

const createMockSummaryMetaRepository = () => ({
  create: vi.fn().mockResolvedValue({ id: 'meta-1' }),
  encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined),
});

const createMockNamedEntityRepository = () => ({ create: vi.fn() });

const createMockContextItemVersionRepository = () => ({
  create: vi.fn(),
  findById: vi.fn(),
  getVersionsByChangeReason: vi.fn().mockResolvedValue([]),
  encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined),
});

const createMockConfigService = () => ({
  get: vi.fn().mockImplementation((key: string) => {
    if (key === 'TEXT_URL') return 'http://localhost:8862';
    if (key === 'NLP_URL') return 'http://localhost:8864';
    return undefined;
  }),
});

const createMockPromptAssemblyService = () => ({
  assemble: vi.fn().mockResolvedValue({
    userPrompt: 'assembled',
    systemPrompt: '',
    hyperparameters: {},
    responseFormat: null,
    resolvedFrom: 'default',
  }),
});

describe('SummaryService.callTextService — tenant TEXT fallback (B-03)', () => {
  let mockContextItemRepository: ReturnType<typeof createMockContextItemRepository>;
  let mockHttpService: { axiosRef: { post: ReturnType<typeof vi.fn> } };
  let mockHarnessPolicyService: {
    resolveTextSelection: ReturnType<typeof vi.fn>;
    resolveTextFallbackWalk: ReturnType<typeof vi.fn>;
  };
  let service: SummaryService;

  const providerSideError = () => {
    const err = new Error('TEXT provider error') as Error & { response?: unknown };
    err.response = { status: 502, data: { detail: 'upstream LLM failure' } };
    return err;
  };

  const connectPhaseError = () => {
    const err = new Error('connect ECONNREFUSED') as Error & { code?: string };
    err.code = 'ECONNREFUSED';
    return err;
  };

  const buildService = () => {
    mockContextItemRepository = createMockContextItemRepository();
    mockHttpService = { axiosRef: { post: vi.fn() } };
    mockHarnessPolicyService = {
      resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'primary-provider', model: 'primary-model' }),
      resolveTextFallbackWalk: vi.fn().mockResolvedValue({ selections: [] }),
    };

    return new SummaryService(
      mockContextItemRepository as any,
      createMockConsultationRepository() as any,
      createMockSummaryMetaRepository() as any,
      createMockNamedEntityRepository() as any,
      mockHttpService as any,
      createMockConfigService() as any,
      createMockEventEmitter() as any,
      createMockClsService() as any,
      createMockContextItemVersionRepository() as any,
      createMockPromptAssemblyService() as any,
      { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('') } as any, // secretsService
      undefined, // userProfileRepository
      undefined, // harnessAuditService
      undefined, // harnessGatewayService
      mockHarnessPolicyService as any,
    );
  };

  const lastPostBody = () => {
    const call = mockHttpService.axiosRef.post.mock.calls.at(-1)!;
    return call[1] as { provider?: string; model?: string };
  };

  beforeEach(() => {
    service = buildService();
  });

  describe('TASK-1150 — the bound connection', () => {
    const SIBLING = 'https://sibling.hospital.example.com/v1';
    const BACKUP = 'https://backup.hospital.example.com/v1';
    const bound = (url: string, connection: string) => ({ provider: 'openai-compatible', api_key: `key-${connection}`, funding: 'tenant', base_url: url, connection_id: connection });
    const primary = { provider: 'openai-compatible', model: 'qwen3', providerOverride: bound(SIBLING, 'conn-sibling') };
    const urls = () => mockHttpService.axiosRef.post.mock.calls.map((call) => (call[1] as any).provider_overrides?.['openai-compatible']?.base_url);

    beforeEach(() => {
      mockHarnessPolicyService.resolveTextSelection.mockResolvedValue(primary);
    });

    it('sends the selected model to the connection it is bound to, so enrichment leaves it alone (AC-13)', async () => {
      mockHttpService.axiosRef.post.mockResolvedValue({ data: { summary: 'S' } });
      await service.generatePreSummary('c-1', { options: {} } as any);
      expect(urls()).toEqual([SIBLING]);
    });

    it('tries a sibling with the same provider and wire id: it is another endpoint (AC-20)', async () => {
      mockHttpService.axiosRef.post.mockRejectedValueOnce(providerSideError()).mockResolvedValueOnce({ data: { summary: 'S' } });
      mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ ...primary, candidateKind: 'fallback-model', providerOverride: bound(BACKUP, 'conn-backup') }] });
      await service.generatePreSummary('c-1', { options: {} } as any);
      expect(urls()).toEqual([SIBLING, BACKUP]);
    });

    it('still skips a repeat of the very endpoint that failed', async () => {
      mockHttpService.axiosRef.post.mockRejectedValue(providerSideError());
      mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ ...primary, candidateKind: 'fallback-model' }] });
      await expect(service.generatePreSummary('c-1', { options: {} } as any)).rejects.toThrow('TEXT provider error');
      expect(urls()).toEqual([SIBLING]);
    });

    it('a guardrail stop is never walked past', async () => {
      const stop = Object.assign(new Error('blocked'), { response: { status: 422, data: { type: GUARDRAIL_BLOCKED_PROBLEM_TYPE } } });
      mockHttpService.axiosRef.post.mockRejectedValue(stop);
      mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ ...primary, candidateKind: 'fallback-model', model: 'other' }] });
      await expect(service.generatePreSummary('c-1', { options: {} } as any)).rejects.toThrow('blocked');
      expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(1);
    });
  });

  it('retries against the tenant fallback selection on a provider-side failure', async () => {
    mockHttpService.axiosRef.post.mockRejectedValueOnce(providerSideError()).mockResolvedValueOnce({
      data: { summary: 'S (fallback)', modelName: 'fallback-model' },
    });
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ provider: 'fallback-provider', model: 'fallback-model' }] });

    await service.generatePreSummary('c-1', {} as any);

    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(2);
    expect(mockHarnessPolicyService.resolveTextFallbackWalk).toHaveBeenCalledWith('tenant-1', 'finalize', null);
    expect(lastPostBody().provider).toBe('fallback-provider');
    expect(lastPostBody().model).toBe('fallback-model');
  });

  it('propagates the ORIGINAL error (BadRequestException) when no fallback is configured', async () => {
    mockHttpService.axiosRef.post.mockRejectedValue(providerSideError());
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [] });

    await expect(service.generatePreSummary('c-1', {} as any)).rejects.toThrow(/TEXT provider error/);

    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(1); // no retry attempted
  });

  it('does not retry when the fallback resolves to the SAME provider as the primary', async () => {
    mockHttpService.axiosRef.post.mockRejectedValue(providerSideError());
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ provider: 'primary-provider', model: 'primary-model' }] });

    await expect(service.generatePreSummary('c-1', {} as any)).rejects.toThrow();

    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(1);
  });

  it('is NOT eligible for a connect-phase failure (unreachable TEXT) — no fallback attempted', async () => {
    mockHttpService.axiosRef.post.mockRejectedValue(connectPhaseError());
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ provider: 'fallback-provider', model: 'fallback-model' }] });

    await expect(service.generatePreSummary('c-1', {} as any)).rejects.toThrow();

    expect(mockHarnessPolicyService.resolveTextFallbackWalk).not.toHaveBeenCalled();
    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(1);
  });

  it('surfaces the ORIGINAL primary error when the fallback attempt ALSO fails', async () => {
    mockHttpService.axiosRef.post.mockRejectedValueOnce(providerSideError()).mockRejectedValueOnce(new Error('fallback provider also down'));
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({ selections: [{ provider: 'fallback-provider', model: 'fallback-model' }] });

    await expect(service.generatePreSummary('c-1', {} as any)).rejects.toThrow(/TEXT provider error/);

    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(2);
  });

  // TASK-1150 — the order is the whole chain, not its first entry (AC-20).
  it('walks every candidate in order until one serves (TASK-1150 AC-20)', async () => {
    mockHttpService.axiosRef.post
      .mockRejectedValueOnce(providerSideError())
      .mockRejectedValueOnce(providerSideError())
      .mockResolvedValueOnce({ data: { summary: 'S', modelName: 'platform-model' } });
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({
      selections: [
        { provider: 'tenant-provider', model: 'tenant-model', candidateKind: 'tenant-default' },
        { provider: 'lm-studio', model: 'platform-model', candidateKind: 'platform-default' },
      ],
    });

    await service.generatePreSummary('c-1', {} as any);

    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(3);
    expect(lastPostBody()).toMatchObject({ provider: 'lm-studio', model: 'platform-model' });
  });

  it('a different model on the same provider is a real next candidate (TASK-1150)', async () => {
    mockHttpService.axiosRef.post.mockRejectedValueOnce(providerSideError()).mockResolvedValueOnce({ data: { summary: 'S', modelName: 'other' } });
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({
      selections: [{ provider: 'primary-provider', model: 'other-model', candidateKind: 'tenant-default' }],
    });

    await service.generatePreSummary('c-1', {} as any);

    expect(lastPostBody().model).toBe('other-model');
  });

  it('sends a candidate its own credential, not a by-name lookup (TASK-1150)', async () => {
    mockHttpService.axiosRef.post.mockRejectedValueOnce(providerSideError()).mockResolvedValueOnce({ data: { summary: 'S', modelName: 'm' } });
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({
      selections: [
        { provider: 'openai', model: 'm', candidateKind: 'tenant-default', providerOverride: { provider: 'openai', api_key: 'own', funding: 'tenant' } },
      ],
    });

    await service.generatePreSummary('c-1', {} as any);

    expect(lastPostBody().provider_overrides).toEqual({ openai: { api_key: 'own', funding: 'tenant' } });
  });

  it('starts no new candidate once the time limit is spent, and the original failure surfaces (TASK-1150 AC-23)', async () => {
    mockHttpService.axiosRef.post.mockRejectedValue(providerSideError());
    mockHarnessPolicyService.resolveTextFallbackWalk.mockResolvedValue({
      selections: [{ provider: 'tenant-provider', model: 'tenant-model', candidateKind: 'tenant-default' }],
      retry: { maxRetries: 3, totalBudgetMs: 0 },
    });

    await expect(service.generatePreSummary('c-1', {} as any)).rejects.toThrow(/TEXT provider error/);

    expect(mockHttpService.axiosRef.post).toHaveBeenCalledTimes(1);
  });

  it('resolves the primary selection with the CLS tenant + finalize task explicitly', async () => {
    mockHttpService.axiosRef.post.mockResolvedValue({ data: { summary: 'S', modelName: 'm' } });

    await service.generatePreSummary('c-1', {} as any);

    expect(mockHarnessPolicyService.resolveTextSelection).toHaveBeenCalledWith('tenant-1', 'finalize', null);
  });
});
