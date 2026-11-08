/**
 * TASK-1166 OD-16 — `AiModel.isPlatformDefaultFor` is no longer a column. The response field of the
 * same name is DERIVED from the SYSTEM `AiRoutingPolicy` default rows that bind each model, read in
 * ONE batched query per list (never one per row), and only for the task keys a platform-default
 * election writes (`text.generation`, `stt.transcribe`, `tts.synthesize`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTaskKind, PLATFORM_DEFAULT_TASK_KEY_BY_KIND, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiModelService } from '../aiModel.service';

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  name: id,
  description: null,
  tenantId: SYSTEM_TENANT_ID,
  provider: 'lm-studio',
  taskType: 'TEXT_GENERATION',
  deploymentKind: 'SELF_HOSTED',
  availability: 'NOT_APPLICABLE',
  resourceStatus: 'ENABLED',
  tags: [],
  languages: [],
  metaData: null,
  limitedToPlans: [],
  sourceConnectionId: null,
  wireModelId: id,
  format: 'GGUF',
  libraryName: 'llama.cpp',
  updatedAt: new Date('2026-11-08T00:00:00Z'),
  ...over,
});

const MODELS = [row('m-text'), row('m-both'), row('m-none')];
const ELECTIONS = [
  { modelId: 'm-text', taskKey: 'text.generation', tenantId: SYSTEM_TENANT_ID, isDefault: true },
  { modelId: 'm-both', taskKey: 'tts.synthesize', tenantId: SYSTEM_TENANT_ID, isDefault: true },
  { modelId: 'm-both', taskKey: 'stt.transcribe', tenantId: SYSTEM_TENANT_ID, isDefault: true },
  // A guardrail election is not a platform-default election: never reported as one.
  { modelId: 'm-none', taskKey: 'guardrail.safety', tenantId: SYSTEM_TENANT_ID, isDefault: true },
];

let clsTenant: string | null = null;
const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? clsTenant : k === 'user' ? { id: 'admin', roles: ['SUPER_ADMIN'] } : null)), set: vi.fn() };
const modelRepo = { findAll: vi.fn(async () => MODELS), count: vi.fn(async () => MODELS.length), findById: vi.fn(async (id: string) => MODELS.find((m) => m.id === id) ?? null) };
const routing = { findAll: vi.fn(async (): Promise<unknown[]> => ELECTIONS) };

function build(): AiModelService {
  return new (AiModelService as unknown as new (...args: unknown[]) => AiModelService)(
    modelRepo,
    { baseClient: {} },
    { emit: vi.fn() },
    cls,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    routing,
  );
}

const expectOneBatchedRead = (ids: string[]) => {
  expect(routing.findAll).toHaveBeenCalledTimes(1);
  expect(routing.findAll).toHaveBeenCalledWith({
    filters: {
      tenantId: SYSTEM_TENANT_ID,
      isDefault: true,
      modelId: { in: ids },
      taskKey: { in: Object.values(PLATFORM_DEFAULT_TASK_KEY_BY_KIND) },
    },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  clsTenant = null;
});

describe('TASK-1166 OD-16 — isPlatformDefaultFor is derived from SYSTEM routing elections', () => {
  it('the admin list reports each model’s elections from ONE routing read', async () => {
    const byId = new Map((await build().getAllForAdmin()).map((m) => [m.id, m.isPlatformDefaultFor]));
    expect(byId.get('m-text')).toEqual([AiTaskKind.TEXT_GENERATION]);
    expect(byId.get('m-both')).toEqual([AiTaskKind.SPEECH_TO_TEXT, AiTaskKind.TEXT_TO_SPEECH]);
    expect(byId.get('m-none')).toEqual([]);
    expectOneBatchedRead(['m-text', 'm-both', 'm-none']);
  });

  it('the paginated registry list derives the same way', async () => {
    const page = await build().list({ page: 1, limit: 10 });
    expect(page.data.find((m) => m.id === 'm-both')?.isPlatformDefaultFor).toEqual([AiTaskKind.SPEECH_TO_TEXT, AiTaskKind.TEXT_TO_SPEECH]);
    expectOneBatchedRead(['m-text', 'm-both', 'm-none']);
  });

  it('the read-only registry view derives the same way', async () => {
    const page = await build().listRegistry({ page: 1, limit: 10 });
    expect(page.data.find((m) => m.id === 'm-text')?.isPlatformDefaultFor).toEqual([AiTaskKind.TEXT_GENERATION]);
    expect(page.data.find((m) => m.id === 'm-none')?.isPlatformDefaultFor).toEqual([]);
    expectOneBatchedRead(['m-text', 'm-both', 'm-none']);
  });

  it('a single row read derives too', async () => {
    expect((await build().getById('m-text'))?.isPlatformDefaultFor).toEqual([AiTaskKind.TEXT_GENERATION]);
    expectOneBatchedRead(['m-text']);
  });

  it('the registry view refuses a query on isPlatformDefaultFor — it is not a column any more', async () => {
    await expect(build().listRegistry({ page: 1, limit: 10, sort: 'isPlatformDefaultFor:asc' } as never)).rejects.toThrow(/isPlatformDefaultFor/);
  });
});
