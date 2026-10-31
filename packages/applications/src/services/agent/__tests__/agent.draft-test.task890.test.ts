/**
 * TASK-890 §3.8 / §3.13 (L8) — the draft-agent test bench.
 *
 * What these tests are actually pinning:
 *
 *  1. **A dry run costs nothing.** It is the DEFAULT, it generates nothing and it meters nothing
 *     — that is the whole reason an author would use it to find out what their prompt renders to.
 *  2. **A non-dry run is ordinary tenant spend.** The quota precheck happens BEFORE the upstream
 *     call (a run refused for quota must never have reached TEXT), and finalize records
 *     `generate.stream` with `trigger: 'AGENT_TEST'` so the spend is attributable to the bench
 *     rather than to a consultation.
 *  3. **The bench compiles the draft through the SAME path publish uses**, so a blocking finding
 *     refuses the test with the identical shape the console already renders.
 *  4. **The frozen context schema is ENFORCING** (orchestrator decision, TASK-859 invariant 3): a
 *     call omitting a required context kind is refused, and the refusal NAMES what is missing.
 */
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AgentTask, ResourceStatusType, SYSTEM_TENANT_ID, WorkflowDefinitionStatus } from '@arcaai/domains';
import { AgentService } from '../agent.service';
import { AgentDraftTestService } from '../agent-draft-test.service';
import { TextRequestEnrichmentService } from '../../text-request/text-request-enrichment.service';
import { asInputBlock, dataBlocksOf, readByModel, withPlatformRules } from './compose-expectations';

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

/** An APPROVED, version-pinned template — the only instruction shape `variables` may ride on. */
function bindTemplate(content: string): void {
  mockPromptTemplateRepository.findById.mockResolvedValue({ id: 'tpl-1', name: 'SOAP', status: 'APPROVED', content, approvedVersionNumber: 1 });
  mockPromptVersionRepository.findByVersionNumber.mockResolvedValue({ versionNumber: 1, content });
}

function makeService() {
  return new AgentService(
    mockAgentRepository as never,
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
    mockDraftTest as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clsStore.tenantId = TENANT;
  clsStore.user = { id: 'user-1', roles: [] };
  mockClsService.get.mockImplementation((key: string) => clsStore[key]);
  mockClsService.run.mockImplementation(async (_options: unknown, work: () => unknown) => work());
  mockAiModelRepository.findById.mockResolvedValue(LLM_MODEL);
  mockFallbackRepository.findByAgentId.mockResolvedValue([]);
  mockProviderConnections.resolveConnection.mockResolvedValue({ source: 'system', encryptedApiKey: new Uint8Array([1]) });
  mockDraftTest.submit.mockResolvedValue({ taskId: 'task-1', streamUrl: 'text-generations/tasks/task-1/stream' });
  mockContextSchemas.resolveReference.mockResolvedValue(OPEN_CONTEXT_SCHEMA);
});

describe('testDraft — dry run (the default)', () => {
  it('renders both prompts over the §3.3 scope, resolves the target, and generates NOTHING', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    const ack = await makeService().testDraft('agent-1', {
      context: { clinic: 'Ward B' },
      input: { text: 'Summarise {{input.note}}', note: 'the visit' },
    });

    expect(ack.mode).toBe('dry-run');
    // Pointer in the system message, value as a data block in the user message (TASK-1047 D1).
    expect(ack.assembledSystemPrompt).toBe(withPlatformRules('You are a scribe for [see the context_clinic data section below].'));
    expect(readByModel({ system_prompt: ack.assembledSystemPrompt, prompt: ack.assembledUserPrompt })).toBe(
      withPlatformRules('You are a scribe for Ward B.'),
    );
    expect(dataBlocksOf(ack.assembledUserPrompt!).get('context_clinic')).toBe('Ward B');
    expect(ack.assembledUserPrompt).toContain(asInputBlock('Summarise the visit'));
    expect(ack.taskId).toBeUndefined();
    expect(mockDraftTest.submit).not.toHaveBeenCalled();
  });

  // TASK-1036 OD-8 — the bench reads the user turn the way invocation does: `message`, else `text`.
  it('reads `input.message` as the user turn', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    const ack = await makeService().testDraft('agent-1', {
      context: { clinic: 'Ward B' },
      input: { message: 'Summarise {{input.note}}', note: 'the visit' },
    });
    expect(ack.assembledUserPrompt).toContain(asInputBlock('Summarise the visit'));
  });

  it('resolves the target off the agent`s own row, with a DERIVED funding tier', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    const ack = await makeService().testDraft('agent-1', { context: { clinic: 'Ward B' } });
    // `platform` because the credential that would serve the call resolved from the SYSTEM tier.
    expect(ack.resolved).toEqual({ provider: 'lm-studio', model: 'gemma-4-e2b-it-qat', fundingTier: 'platform', source: 'row' });
  });

  // TASK-890 F9 — the bench resolved the target off `sourceUri`, the row's LOCATOR, which §3.1
  // retired as a routing input. A row whose locator differs from its provider-native id (every
  // Hub-sourced or Azure row) benched against a name the engine does not know.
  it('resolves the target off the ROUTED wireModelId, not the locator sourceUri', async () => {
    mockAiModelRepository.findById.mockResolvedValue({ ...LLM_MODEL, sourceUri: 'google/gemma-4-E2B-it', wireModelId: 'gemma-4-e2b-it-qat' });
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    const ack = await makeService().testDraft('agent-1', { context: { clinic: 'Ward B' } });
    expect(ack.resolved).toMatchObject({ model: 'gemma-4-e2b-it-qat' });
  });

  it('takes a caller `{provider, model}` pair verbatim and marks the target `override`', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    const ack = await makeService().testDraft('agent-1', { context: { clinic: 'Ward B' }, provider: 'azure-openai', model: 'gpt-5.4-mini' });
    expect(ack.resolved).toMatchObject({ provider: 'azure-openai', model: 'gpt-5.4-mini', source: 'override' });
  });

  it('refuses a PARTIAL provider/model override', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await expect(makeService().testDraft('agent-1', { provider: 'azure-openai' })).rejects.toMatchObject({
      response: { code: 'PROVIDER_MODEL_PAIR' },
    });
  });

  it('answers 400 NAMING the path when a prompt variable does not resolve', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await expect(makeService().testDraft('agent-1', {})).rejects.toMatchObject({
      response: { code: 'PROMPT_VARIABLE_UNRESOLVED', path: 'context.clinic' },
    });
  });

  it('resolves an `instruction.variables` `{ path }` binding before the bare-name overlay', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(
      agent({ instruction: { promptTemplateId: 'tpl-1', promptVersionNumber: 1, variables: { tone: { path: 'context.style' } } } }),
    );
    bindTemplate('Tone: {{tone}} / {{context.style}}');
    const ack = await makeService().testDraft('agent-1', { context: { style: 'concise' } });
    expect(readByModel({ system_prompt: ack.assembledSystemPrompt, prompt: ack.assembledUserPrompt })).toBe(
      withPlatformRules('Tone: concise / concise'),
    );
  });

  it('lets the caller`s `variables` win over the agent`s own binding', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(
      agent({ instruction: { promptTemplateId: 'tpl-1', promptVersionNumber: 1, variables: { tone: { value: 'formal' } } } }),
    );
    bindTemplate('Tone: {{tone}}');
    const ack = await makeService().testDraft('agent-1', { variables: { tone: 'blunt' } });
    expect(readByModel({ system_prompt: ack.assembledSystemPrompt, prompt: ack.assembledUserPrompt })).toBe(withPlatformRules('Tone: blunt'));
  });
});

describe('testDraft — the gates', () => {
  it('refuses a PUBLISHED row with 409 and points at the invocation route', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ status: WorkflowDefinitionStatus.PUBLISHED }));
    await expect(makeService().testDraft('agent-1', {})).rejects.toBeInstanceOf(ConflictException);
  });

  it('a foreign (or SYSTEM) row is 404, never 403', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ tenantId: SYSTEM_TENANT_ID }));
    await expect(makeService().testDraft('agent-1', {})).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses with the findings when compiling the draft blocks (the same shape publish answers)', async () => {
    mockAiModelRepository.findById.mockResolvedValue({ ...LLM_MODEL, resourceStatus: ResourceStatusType.DISABLED });
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await expect(makeService().testDraft('agent-1', { context: { clinic: 'x' } })).rejects.toMatchObject({
      response: { code: 'MODEL_DISABLED', findings: expect.any(Array) },
    });
  });

  it('refuses a context payload that omits a REQUIRED kind of the frozen schema, naming it', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ contextSchemaId: 'schema-1', instruction: { systemPrompt: 'hi' } }));
    mockContextSchemas.resolveReference.mockResolvedValue({
      outcome: 'resolved',
      schemaId: 'schema-1',
      versionNumber: 1,
      versionId: 'schema-1-v1',
      payloadSchema: { type: 'object', required: ['visit'], properties: { visit: { type: 'object' } } },
    });
    await expect(makeService().testDraft('agent-1', { context: {} })).rejects.toMatchObject({
      response: { code: 'CONTEXT_SCHEMA_VIOLATION', findings: expect.arrayContaining([expect.stringContaining('visit')]) },
    });
  });

  /**
   * J3-5 — the bench must accept and render the SEEDED pairing, or an author cannot test the
   * prompts the platform ships. One kind keyed `context` is not an envelope: the bench validates
   * and renders against the kind itself, exactly as the invocation route does, because the whole
   * value of the bench is that what renders here is what production sends.
   */
  it('accepts a FLAT context payload against a schema whose sole kind is `context`, and renders it', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(
      agent({ contextSchemaId: 'schema-legacy', instruction: { systemPrompt: 'Age {{context.safe_age}}.' } }),
    );
    mockContextSchemas.resolveReference.mockResolvedValue({
      outcome: 'resolved',
      schemaId: 'schema-legacy',
      versionNumber: 1,
      versionId: 'schema-legacy-v1',
      payloadSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { context: { type: 'object', properties: { safe_age: { type: 'string' } } } },
      },
    });

    const ack = await makeService().testDraft('agent-1', { context: { safe_age: '41' } });
    expect(readByModel({ system_prompt: ack.assembledSystemPrompt, prompt: ack.assembledUserPrompt })).toBe(withPlatformRules('Age 41.'));
  });

  // TASK-1114 OD-9 — a non-TEXT_GENERATION draft is no longer dry-run only: it runs through its
  // task's own path (pinned in `agent.draft-test.tasks.task1114.test.ts`). This fixture wires no
  // draft resolver / gateway runner, so the honest answer here is the named 503, not DRY_RUN_ONLY.
  it('a non-TEXT_GENERATION draft is no longer refused as dry-run only', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ task: AgentTask.TEXT_TO_SPEECH, instruction: null, parameters: null }));
    mockAiModelRepository.findById.mockResolvedValue({ ...LLM_MODEL, taskType: 'TEXT_TO_SPEECH', provider: 'built-in', availability: 'AVAILABLE' });
    await expect(makeService().testDraft('agent-1', { dryRun: false, input: { text: 'Hello' } })).rejects.toMatchObject({
      response: { code: 'DRAFT_TEST_RUNNER_UNAVAILABLE' },
    });
  });
});

describe('testDraft — a non-dry run', () => {
  it('refuses a live run with nothing to run on, rather than spending quota on an empty prompt', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await expect(makeService().testDraft('agent-1', { dryRun: false, context: { clinic: 'Ward B' } })).rejects.toMatchObject({
      response: { code: 'TEST_INPUT_REQUIRED' },
    });
    expect(mockDraftTest.submit).not.toHaveBeenCalled();
  });

  it('submits through the transport, carrying the bound row`s deploymentKind and no guardrail opt-out', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ parameters: { guards: { enabled: false } } }));
    const ack = await makeService().testDraft('agent-1', { dryRun: false, context: { clinic: 'Ward B' }, input: { text: 'Summarise this.' } });

    expect(ack).toMatchObject({ mode: 'stream', taskId: 'task-1', streamUrl: 'text-generations/tasks/task-1/stream' });
    expect(mockDraftTest.submit).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, provider: 'lm-studio', model: 'gemma-4-e2b-it-qat' }),
    );
    expect(mockDraftTest.submit.mock.calls[0]?.[0]).not.toHaveProperty('guardrailEnabled');
    expect(mockDraftTest.submit.mock.calls[0]?.[0]).toHaveProperty('deploymentKind');
  });

  /**
   * TASK-891 (OD-4) — the bench is where an author CHECKS the reasoning control they just set, so
   * it must obey it. `AgentService` compiles the draft and holds its `parameters.generation`; the
   * transport builds the body. The block has to cross that boundary or the toggle looks broken on
   * the one screen built to prove it works.
   */
  it('hands the compiled draft`s generation block to the transport, so the bench obeys the reasoning control', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent({ parameters: { generation: { temperature: 0.1, reasoning: { enabled: false } } } }));
    await makeService().testDraft('agent-1', { dryRun: false, context: { clinic: 'Ward B' }, input: { text: 'Summarise this.' } });

    expect(mockDraftTest.submit).toHaveBeenCalledWith(expect.objectContaining({ generation: { temperature: 0.1, reasoning: { enabled: false } } }));
  });

  // TASK-1050 finding D — the bench's guardrail evaluation names the agent under test.
  it('hands the draft agent`s slug to the transport, for guardrail attribution', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await makeService().testDraft('agent-1', { dryRun: false, context: { clinic: 'Ward B' }, input: { text: 'Summarise this.' } });

    expect(mockDraftTest.submit).toHaveBeenCalledWith(expect.objectContaining({ agentSlug: 'clinic-summarizer' }));
  });

  it('finalize re-checks the agent (a taskId alone is not authorisation) and delegates the read-back', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    mockDraftTest.finalize.mockResolvedValue({ output: 'done', provider: 'lm-studio', model: 'gemma', usage: null });
    const result = await makeService().finalizeDraftTest('agent-1', { taskId: 'task-1' });
    expect(result.output).toBe('done');
    expect(mockDraftTest.finalize).toHaveBeenCalledWith(TENANT, 'task-1');
  });
});

/**
 * The transport half. `AgentDraftTestService` is what actually spends money, so the two things
 * worth pinning are the ORDER of the precheck and the CONTENT of the ledger row.
 */
describe('AgentDraftTestService — metering (§3.13, OD-E)', () => {
  const post = vi.fn();
  const get = vi.fn();
  const httpService = { axiosRef: { post, get } };
  const configService = { get: vi.fn(() => 'http://text.test') };
  const entitlements = { assertMeterQuota: vi.fn() };
  const usageLedger = { recordUsage: vi.fn() };
  const cls = { get: vi.fn(() => TENANT) };

  function makeTransport() {
    return new AgentDraftTestService(
      cls as never,
      httpService as never,
      configService as never,
      undefined as never,
      undefined as never,
      entitlements as never,
      usageLedger as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    configService.get.mockReturnValue('http://text.test');
    cls.get.mockReturnValue(TENANT);
  });

  it('prechecks `monthlyLlmTokens` BEFORE it posts to TEXT', async () => {
    entitlements.assertMeterQuota.mockRejectedValue(new Error('quota exceeded'));
    await expect(
      makeTransport().submit({ tenantId: TENANT, prompt: 'p', systemPrompt: null, provider: 'lm-studio', model: 'gemma' }),
    ).rejects.toThrow('quota exceeded');
    expect(post).not.toHaveBeenCalled();
  });

  it('records `generate.stream` with `trigger: AGENT_TEST` from TEXT`s own usage block', async () => {
    get.mockResolvedValue({
      data: {
        status: 'completed',
        content: 'the summary',
        provider: 'lm-studio',
        model: 'gemma',
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        usage_detail: {
          endpoint_kind: 'lmstudio.chat',
          task_id: 'task-1',
          provider: 'lm-studio',
          model: 'gemma',
          prompt_tokens: 11,
          completion_tokens: 7,
          occurred_at: '2026-09-06T00:00:00.000Z',
        },
      },
    });
    const outcome = await makeTransport().finalize(TENANT, 'task-1');
    expect(outcome.output).toBe('the summary');
    expect(usageLedger.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        common: expect.objectContaining({ operation: 'generate.stream', attributesJson: expect.objectContaining({ trigger: 'AGENT_TEST' }) }),
      }),
    );
  });

  /**
   * The other half of the same crossing, asserted against the REAL `TextRequestEnrichmentService`
   * rather than a double: the claim is about the body that service builds. `reasoning` is the one
   * hyper-parameter with no first-class field on `GenerateRequest`, so it rides `extra` — which
   * `apps/text` forwards as `extra_body`.
   */
  describe('TASK-891 — the draft`s reasoning posture rides `extra`', () => {
    function makeWiredTransport() {
      return new AgentDraftTestService(
        cls as never,
        httpService as never,
        configService as never,
        undefined as never,
        new TextRequestEnrichmentService({ get: vi.fn().mockReturnValue(TENANT) } as never, undefined, undefined) as never,
        entitlements as never,
        usageLedger as never,
      );
    }

    const base = { tenantId: TENANT, prompt: 'p', systemPrompt: null, provider: 'lm-studio', model: 'gemma' };

    beforeEach(() => {
      // A quota rejection from a sibling case survives `clearAllMocks` (it clears calls, not
      // implementations), and would stop the post this spec is about ever happening.
      entitlements.assertMeterQuota.mockResolvedValue(undefined);
      // The meta frame `readGenerationId` waits for, so `submit` completes instead of timing out.
      post.mockImplementation(async () => ({ data: Readable.from(['data: {"generation_id":"task-1"}\n\n']) }));
    });

    const sentBody = () => post.mock.calls.at(-1)?.[1] as Record<string, unknown>;

    it('a draft that disables reasoning instructs the engine not to reason', async () => {
      await makeWiredTransport().submit({ ...base, generation: { reasoning: { enabled: false } } });

      expect(sentBody().reasoning).toEqual({ enabled: false });
    });

    it('a draft with no reasoning opinion sends no `reasoning` key at all', async () => {
      await makeWiredTransport().submit({ ...base, generation: { temperature: 0.1 } });

      expect(Object.keys(sentBody())).not.toContain('reasoning');
    });

    // TASK-1050 finding D — the agent under test is the evaluation's `agent_slug`.
    it('the draft agent`s slug rides as `agent_slug`', async () => {
      await makeWiredTransport().submit({ ...base, agentSlug: 'clinic-summarizer' });

      expect(sentBody().agent_slug).toBe('clinic-summarizer');
    });
  });

  it('refuses to finalize a task that has not completed, naming the state', async () => {
    get.mockResolvedValue({ data: { status: 'running' } });
    await expect(makeTransport().finalize(TENANT, 'task-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(usageLedger.recordUsage).not.toHaveBeenCalled();
  });

  it('records NOTHING when TEXT reported no counters at all (never a row saying nothing happened)', async () => {
    get.mockResolvedValue({ data: { status: 'completed', content: 'x', provider: 'lm-studio', model: 'gemma' } });
    await makeTransport().finalize(TENANT, 'task-1');
    expect(usageLedger.recordUsage).not.toHaveBeenCalled();
  });

  /**
   * J3-4 — the bench billed NOTHING, ever, and said nothing about it.
   *
   * `record()` read `usage_detail` off `GET /tasks/{id}`, a key that route did not have (its
   * response carried `content`, `usage`, `provider`, `model` and the timestamps — no
   * `endpoint_kind`, no `usage_detail`). `parseTextUsageDetail` correctly refuses to invent an
   * endpoint kind, so it returned `null` and `record()` returned on the next line — silently.
   * Measured on dev: the console rendered "1490 tokens · served by lm-studio/gemma-4-e2b-it-qat"
   * while `AiUsageEvent` gained no row, on any run.
   *
   * `apps/text` now persists the block (J3-4, `TaskState.usage_detail`), which is the real fix.
   * These two pin the parts that must hold even so: a gateway talking to an OLDER text still
   * bills from the counts it DID get, and a decline is never silent again.
   */
  it('falls back to the bare token counts when TEXT sent no usage_detail', async () => {
    get.mockResolvedValue({
      data: {
        status: 'completed',
        content: 'the summary',
        provider: 'lm-studio',
        model: 'gemma',
        usage: { prompt_tokens: 698, completion_tokens: 792, total_tokens: 1490 },
      },
    });

    await makeTransport().finalize(TENANT, 'task-1');

    expect(usageLedger.recordUsage).toHaveBeenCalledTimes(1);
    const [batch] = usageLedger.recordUsage.mock.calls[0] as [{ common: Record<string, unknown>; units: Array<{ quantity: number }> }];
    expect(batch.common).toMatchObject({ operation: 'generate.stream', provider: 'lm-studio', model: 'gemma' });
    expect(batch.common.attributesJson).toMatchObject({ trigger: 'AGENT_TEST' });
    // `lm-studio` runs on the platform's own hardware — billing it as CLOUD forks the dimension.
    expect(batch.common.deployment).toBe('SELF_HOSTED');
    expect(batch.units.map((unit) => unit.quantity)).toEqual(expect.arrayContaining([698, 792]));
  });

  it('LOGS when it declines to meter — the silence is why this survived to the release phase', async () => {
    const transport = makeTransport();
    const warn = vi.spyOn((transport as unknown as { logger: { warn: (arg: unknown) => void } }).logger, 'warn');
    get.mockResolvedValue({ data: { status: 'completed', content: 'x', provider: 'lm-studio', model: 'gemma' } });

    await transport.finalize(TENANT, 'task-1');

    expect(usageLedger.recordUsage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('unmetered') }));
  });
});

/**
 * TASK-958 F11 — the bench spends the account the DRAFT is bound to.
 *
 * `AgentDraftTestService` pre-sets `provider_overrides` from the bound connection, but it
 * can only do that if this service tells it which one: the model row is resolved here and
 * nowhere else on the bench path.
 */
describe('testDraft — the bound connection travels to the transport', () => {
  it('passes the primary model`s connection when the target is the row`s own', async () => {
    mockAiModelRepository.findById.mockResolvedValue({
      ...LLM_MODEL,
      provider: 'azure',
      sourceConnectionId: 'conn-azure-2',
      wireModelId: 'gpt-5.4-mini',
    });
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await makeService().testDraft('agent-1', { context: { clinic: 'Ward B' }, input: { text: 'go' }, dryRun: false });
    expect(mockDraftTest.submit).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'conn-azure-2', connectionProvider: 'azure' }));
  });

  it('sends no connection for a caller-supplied {provider, model} override — that is a different target', async () => {
    mockAiModelRepository.findById.mockResolvedValue({
      ...LLM_MODEL,
      provider: 'azure',
      sourceConnectionId: 'conn-azure-2',
      wireModelId: 'gpt-5.4-mini',
    });
    mockAgentRepository.findByIdVisible.mockResolvedValue(agent());
    await makeService().testDraft('agent-1', {
      context: { clinic: 'Ward B' },
      input: { text: 'go' },
      dryRun: false,
      provider: 'lm-studio',
      model: 'gemma-4-e2b-it-qat',
    });
    const sent = mockDraftTest.submit.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(sent.connectionId).toBeUndefined();
  });
});
