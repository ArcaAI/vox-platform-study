/**
 * TASK-1114 OD-9 / AC-13 / AC-17 — a NON-DRY draft test of a SPEECH_TO_TEXT, TEXT_TO_SPEECH or
 * NAMED_ENTITY_RECOGNITION agent runs the DRAFT spec through that task's own path (the gateway's
 * registered `DraftTaskRunner`), and `DRY_RUN_ONLY` is gone.
 *
 * Pinned here: the draft is resolved IN MEMORY (`AgentResolverService.resolveDraft`, never a slug
 * read, so a published version is never what runs); the ack is `mode: 'run'` with the frozen
 * task-shaped `result`; test-only overrides reach the runner and nothing is written to the agent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentTask, ResourceStatusType, SYSTEM_TENANT_ID, WorkflowDefinitionStatus } from '@arcaai/domains';
import { AgentService } from '../agent.service';

const TENANT = '50000000-0000-0000-0000-000000000000';

const clsStore: Record<string, unknown> = { tenantId: TENANT, user: { id: 'user-1', roles: [] } };
const mockClsService = {
  get: vi.fn((key: string) => clsStore[key]),
  set: vi.fn((key: string, value: unknown) => {
    clsStore[key] = value;
  }),
  run: vi.fn(async (_options: unknown, work: () => unknown) => work()),
};
const mockEventEmitter = { emit: vi.fn() };
const mockAgentRepository = { findByIdVisible: vi.fn(), findPublishedActiveBySlug: vi.fn() };
const mockFallbackRepository = { findByAgentId: vi.fn(async () => []) };
const LLM_MODEL = {
  id: 'model-llm',
  tenantId: SYSTEM_TENANT_ID,
  slug: 'lms-gemma-4-e2b-it-qat',
  taskType: 'TEXT_GENERATION',
  provider: 'lm-studio',
  sourceUri: 'gemma-4-e2b-it-qat',
  // TASK-890 §3.1 — routing sends `wireModelId`; the publish gate refuses an engine/cloud row
  // that declares none, and the bench compiles through the SAME gate.
  wireModelId: 'gemma-4-e2b-it-qat',
  resourceStatus: ResourceStatusType.ENABLED,
  metaData: null,
};
const mockAiModelRepository = { findById: vi.fn(async () => LLM_MODEL), findByTaskTypeSharedRead: vi.fn(async () => []) };
const mockPromptTemplateRepository = { findById: vi.fn() };
const mockPromptVersionRepository = { findByVersionNumber: vi.fn() };
const mockDatabaseService = { baseClient: { $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb({})) } };
const mockProviderConnections = {
  resolveConnection: vi.fn(async () => ({ source: 'system', encryptedApiKey: new Uint8Array([1]) })),
  findRow: vi.fn(async () => null),
};
const mockContextSchemas = { resolveReference: vi.fn() };
/**
 * An OPEN context schema bound by the fixture agent: an undeclared reference blocks publish and
 * the bench, so the fixture declares a `context` root that admits the paths these cases read.
 */
const OPEN_CONTEXT_SCHEMA = {
  outcome: 'resolved',
  schemaId: 'schema-open',
  versionNumber: 1,
  versionId: 'schema-open-v1',
  payloadSchema: { type: 'object' },
};

const mockDraftTest = { submit: vi.fn(), finalize: vi.fn() };

function agent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'agent-1',
    tenantId: TENANT,
    slug: 'clinic-summarizer',
    name: 'Clinic summarizer',
    description: null,
    task: AgentTask.TEXT_GENERATION,
    versionNumber: 1,
    status: WorkflowDefinitionStatus.DRAFT,
    isActive: false,
    modelId: 'model-llm',
    contextSchemaId: 'schema-open',
    contextSchemaVersionNumber: null,
    instruction: { systemPrompt: 'You are a scribe for {{context.clinic}}.' },
    parameters: null,
    inputSchema: null,
    outputSchema: null,
    tools: null,
    tags: [],
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    resourceStatus: ResourceStatusType.ENABLED,
    validate: vi.fn(),
    ...overrides,
  } as never;
}

const runner = { runDraftTask: vi.fn() };
const draftTest = { submit: vi.fn(), finalize: vi.fn(), draftTaskRunner: runner as unknown };
const DRAFT_RESOLVED = { agentId: 'agent-1', agentVersionId: 'agent-1', slug: 'clinic-summarizer', task: 'X', models: [] };
const resolver = { resolveDraft: vi.fn(async () => DRAFT_RESOLVED) };
const agentWrites = { update: vi.fn(), create: vi.fn() };

function makeService(withResolver = true) {
  return new AgentService(
    { ...mockAgentRepository, ...agentWrites } as never,
    mockFallbackRepository as never,
    mockAiModelRepository as never,
    mockEventEmitter as never,
    mockClsService as never,
    mockDatabaseService as never,
    undefined as never,
    mockProviderConnections as never,
    mockPromptTemplateRepository as never,
    mockPromptVersionRepository as never,
    undefined as never,
    undefined as never,
    mockContextSchemas as never,
    undefined as never,
    draftTest as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    undefined as never,
    withResolver ? (resolver as never) : undefined,
  );
}

function draftOf(task: AgentTask, taskType: string, extra: Record<string, unknown> = {}) {
  mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ task, instruction: null, parameters: null, contextSchemaId: null, ...extra }));
  mockAiModelRepository.findById.mockResolvedValue({ ...LLM_MODEL, taskType, provider: 'built-in', availability: 'AVAILABLE' } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  clsStore.tenantId = TENANT;
  clsStore.user = { id: 'user-1', roles: [] };
  mockClsService.get.mockImplementation((key: string) => clsStore[key]);
  mockFallbackRepository.findByAgentId.mockResolvedValue([]);
  mockProviderConnections.resolveConnection.mockResolvedValue({ source: 'system', encryptedApiKey: new Uint8Array([1]) });
  mockContextSchemas.resolveReference.mockResolvedValue(OPEN_CONTEXT_SCHEMA);
  draftTest.draftTaskRunner = runner;
});

describe('testDraft — a non-dry NON-TEXT draft test (TASK-1114)', () => {
  it('NER: runs the DRAFT resolved in memory and answers mode "run" with the ner result', async () => {
    draftOf(AgentTask.NAMED_ENTITY_RECOGNITION, 'TOKEN_CLASSIFICATION');
    const result = { kind: 'ner', entities: [{ text: 'BP', label: 'VITAL', start: 0, end: 2 }], vitals: null, metrics: { latencyMs: 9 } };
    runner.runDraftTask.mockResolvedValue(result);

    const ack = await makeService().testDraft('agent-1', { dryRun: false, input: { text: 'BP 120/80' } });

    expect(ack.mode).toBe('run');
    expect(ack.result).toEqual(result);
    const [entity, compiled, tenantId] = resolver.resolveDraft.mock.calls[0] as unknown as [{ id: string }, { task: string }, string];
    expect(entity.id).toBe('agent-1');
    expect(compiled.task).toBe(AgentTask.NAMED_ENTITY_RECOGNITION);
    expect(tenantId).toBe(TENANT);
    expect(runner.runDraftTask).toHaveBeenCalledWith({ resolved: DRAFT_RESOLVED, tenantId: TENANT, input: { text: 'BP 120/80' } });
    // Never the published lineage, and nothing is written.
    expect(mockAgentRepository.findPublishedActiveBySlug).not.toHaveBeenCalled();
    expect(agentWrites.update).not.toHaveBeenCalled();
    expect(draftTest.submit).not.toHaveBeenCalled();
  });

  it('TTS: passes the test-only overrides to the run and writes nothing to the agent (AC-17)', async () => {
    draftOf(AgentTask.TEXT_TO_SPEECH, 'TEXT_TO_SPEECH');
    const result = { kind: 'tts', mediaId: 'm-1', url: 'https://signed', expiresAt: 'x', format: 'wav', sampleRate: 24000, durationMs: 900, metrics: {} };
    runner.runDraftTask.mockResolvedValue(result);

    const ack = await makeService().testDraft('agent-1', { dryRun: false, input: { text: 'Hello' }, overrides: { voice: 'af_bella', speed: 1.2 } });

    expect(ack).toMatchObject({ mode: 'run', result });
    expect(runner.runDraftTask).toHaveBeenCalledWith({
      resolved: DRAFT_RESOLVED,
      tenantId: TENANT,
      input: { text: 'Hello' },
      overrides: { voice: 'af_bella', speed: 1.2 },
    });
    expect(agentWrites.update).not.toHaveBeenCalled();
  });

  it('STT: transcribes the given media and answers the job to poll', async () => {
    draftOf(AgentTask.SPEECH_TO_TEXT, 'AUTOMATIC_SPEECH_RECOGNITION');
    runner.runDraftTask.mockResolvedValue({ kind: 'stt', jobId: 'job-9' });

    const ack = await makeService().testDraft('agent-1', { dryRun: false, mediaId: 'media-1', overrides: { languageMode: 'en' } });

    expect(ack.result).toEqual({ kind: 'stt', jobId: 'job-9' });
    expect(runner.runDraftTask).toHaveBeenCalledWith(expect.objectContaining({ mediaId: 'media-1', overrides: { languageMode: 'en' } }));
  });

  it('refuses what the task cannot run on BEFORE anything runs', async () => {
    draftOf(AgentTask.SPEECH_TO_TEXT, 'AUTOMATIC_SPEECH_RECOGNITION');
    await expect(makeService().testDraft('agent-1', { dryRun: false })).rejects.toMatchObject({ response: { code: 'TEST_MEDIA_REQUIRED' } });

    draftOf(AgentTask.NAMED_ENTITY_RECOGNITION, 'TOKEN_CLASSIFICATION');
    await expect(makeService().testDraft('agent-1', { dryRun: false, input: {} })).rejects.toMatchObject({ response: { code: 'TEST_INPUT_REQUIRED' } });

    draftOf(AgentTask.TEXT_TO_SPEECH, 'TEXT_TO_SPEECH');
    await expect(makeService().testDraft('agent-1', { dryRun: false })).rejects.toMatchObject({ response: { code: 'TEST_INPUT_REQUIRED' } });
    expect(runner.runDraftTask).not.toHaveBeenCalled();
  });

  it('answers a named 503 when the gateway registered no task runner', async () => {
    draftOf(AgentTask.NAMED_ENTITY_RECOGNITION, 'TOKEN_CLASSIFICATION');
    draftTest.draftTaskRunner = null;
    await expect(makeService().testDraft('agent-1', { dryRun: false, input: { text: 'x' } })).rejects.toMatchObject({
      response: { code: 'DRAFT_TEST_RUNNER_UNAVAILABLE' },
    });
  });

  it('a dry run of a non-text draft still answers the dry-run ack, running nothing', async () => {
    draftOf(AgentTask.TEXT_TO_SPEECH, 'TEXT_TO_SPEECH');
    const ack = await makeService().testDraft('agent-1', { input: { text: 'Hello' } });
    expect(ack.mode).toBe('dry-run');
    expect(ack).not.toHaveProperty('result');
    expect(runner.runDraftTask).not.toHaveBeenCalled();
    expect(resolver.resolveDraft).not.toHaveBeenCalled();
  });
});
