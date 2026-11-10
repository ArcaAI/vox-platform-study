/** TASK-1169 AC-27 — finalize surfaces the platform-defaults-off 503 when the walker throws it. */
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { SummaryService } from '../summary.service';
import { PlatformDefaultsOffException } from '../../../agent';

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


describe('SummaryService.callTextService — platform defaults off', () => {
  const providerSideError = () => Object.assign(new Error('TEXT provider error'), { response: { status: 502, data: { detail: 'upstream' } } });
  let post: ReturnType<typeof vi.fn>;
  let walk: ReturnType<typeof vi.fn>;
  const buildService = () => {
    const mockContextItemRepository = createMockContextItemRepository();
    post = vi.fn();
    const mockHttpService = { axiosRef: { post } };
    walk = vi.fn().mockResolvedValue({ selections: [] });
    const mockHarnessPolicyService = {
      resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'primary-provider', model: 'primary-model' }),
      resolveTextFallbackWalk: walk,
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


  it('rethrows the 503 body with PLATFORM_DEFAULTS_OFF, not the primary failure', async () => {
    const service = buildService();
    post.mockRejectedValue(providerSideError());
    walk.mockResolvedValue({ selections: [{ provider: 'p', model: 'other', candidateKind: 'fallback-model' }], platformDefaultsOff: true });
    const error = await service.generatePreSummary('c-1', { options: {} } as any).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect((error as PlatformDefaultsOffException).getStatus()).toBe(503);
    expect((error as PlatformDefaultsOffException).getResponse()).toMatchObject({ code: PLATFORM_DEFAULTS_OFF });
  });
});
