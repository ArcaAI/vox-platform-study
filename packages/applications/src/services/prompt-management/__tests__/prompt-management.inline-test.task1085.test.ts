/**
 * TASK-1085 — test an UNSAVED edit of a prompt template.
 *
 * `POST :id/test` (and `:id/test/finalize`) accept `inline: { content, variables }`:
 *
 *  - R1, never ungoverned: the inline body is screened by guardrail SYNCHRONOUSLY (validate, never
 *    register — it is not a version) BEFORE the model is resolved or TEXT is called. A blocking finding
 *    is the same 409 `PROMPT_SCREENING_REFUSED` + `findings` approve answers; an unavailable screen —
 *    or no registry wired at all — is 503 `PROMPT_SCREENING_UNAVAILABLE`. Advisory findings pass.
 *  - never persisted: no PromptVersion, no row write; finalize scores the inline body, does NOT
 *    stamp `lastTest*` onto the saved row, and records the run as a test marked `inline: true`.
 *  - the route's existing guards run first (404-over-403, mutate gate), and `inline` cannot be
 *    combined with a pinned `versionNumber`.
 */
import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { SysEventType } from '@arcaai/domains';

import { PromptManagementService } from '../prompt-management.service';
import { renderPointerMode } from '../../governed-prompt/governed-pieces';

const TENANT = 'tenant-1';
const SAVED = 'Saved body about {{topic}}.';
const EDIT = 'Unsaved edit: summarize {{topic}} for {{audience}}.';
const EDIT_VARIABLES = [
  { name: 'topic', type: 'string', required: true },
  { name: 'audience', type: 'string', required: false, default: 'a GP' },
];

const template = (overrides: Record<string, unknown> = {}) => ({
  id: 'tpl-1',
  tenantId: TENANT,
  scope: 'TENANT_DEFAULT',
  category: 'GENERAL',
  content: SAVED,
  variables: [{ name: 'topic', type: 'string', required: true }],
  version: 4,
  lastTestScore: null as number | null,
  lastTestOutput: null as string | null,
  lastTestAt: null as Date | null,
  ...overrides,
});

const PASS = { passed: true, policyVersion: 'p1', digests: ['d'], findings: [] };
const REFUSED = {
  passed: false,
  policyVersion: 'p1',
  digests: ['d'],
  findings: [{ code: 'PROMPT_SCREENING_INJECTION', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd', reason: 'prompt_injection' }],
};
const UNAVAILABLE = {
  passed: false,
  policyVersion: null,
  digests: ['d'],
  findings: [{ code: 'PROMPT_SCREENING_UNAVAILABLE', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd', reason: 'guardrail screening unavailable' }],
};
const ADVISORY = {
  passed: true,
  policyVersion: 'p1',
  digests: ['d'],
  findings: [{ code: 'PROMPT_SAFETY_ADVISORY', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd', reason: 'prompt_toxicity' }],
};

function sseStream(id: string) {
  // `readGenerationId` reads the first meta frame's `data` off the stream.
  const { Readable } = require('node:stream') as typeof import('node:stream');
  return Readable.from([`data: ${JSON.stringify({ generation_id: id })}\n\n`]);
}

function makeService(
  opts: {
    template?: ReturnType<typeof template>;
    screen?: unknown;
    registry?: 'none' | 'no-validate';
    ability?: boolean;
  } = {},
) {
  const order: string[] = [];
  const validateAuthoredPieces = vi.fn().mockImplementation(async () => {
    order.push('screen');
    return opts.screen ?? PASS;
  });
  const screenAndRegister = vi.fn();
  const governedPrompts =
    opts.registry === 'none'
      ? undefined
      : opts.registry === 'no-validate'
        ? { screenAndRegister, areGoverned: vi.fn(), currentPolicyVersion: vi.fn(), registerPlatformPieces: vi.fn() }
        : { screenAndRegister, validateAuthoredPieces, areGoverned: vi.fn(), currentPolicyVersion: vi.fn(), registerPlatformPieces: vi.fn() };
  const templateRepo = {
    findById: vi.fn().mockResolvedValue(opts.template ?? template()),
    encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined),
    updateWithVersion: vi.fn().mockResolvedValue({ id: 'tpl-1', version: 5 }),
    update: vi.fn(),
  };
  const versionRepo = { findByVersionNumber: vi.fn(), create: vi.fn() };
  const usageCreate = vi.fn().mockImplementation(async (entity: unknown) => entity);
  const usageRepo = { create: usageCreate, findAll: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) };
  const post = vi.fn().mockImplementation(async () => {
    order.push('text');
    return { data: sseStream('task-9') };
  });
  const get = vi.fn().mockResolvedValue({
    data: { status: 'completed', content: '{"summary": "a reasonably long generated answer for the scorer"}', usage: { prompt_tokens: 10, completion_tokens: 5 } },
  });
  const emit = vi.fn();
  const runMetrics = { measureFromTextUsage: vi.fn().mockResolvedValue({ latencyMs: 10, ttftMs: 2, inputTokens: 10, outputTokens: 5, costEstimate: null, provider: null, model: null }) };
  const service = new PromptManagementService(
    templateRepo as never,
    versionRepo as never,
    usageRepo as never,
    {} as never, // departmentService
    { emit } as never,
    {
      get: vi.fn((key: string) =>
        key === 'tenantId'
          ? TENANT
          : key === 'userAbility'
            ? { can: () => opts.ability ?? true }
            : key === 'user'
              ? { id: 'user-1' }
              : key === 'userId'
                ? 'user-1'
                : undefined,
      ),
      set: vi.fn(),
    } as never,
    {} as never, // databaseService
    { axiosRef: { get, post } } as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    { getSecretOptional: vi.fn().mockResolvedValue('') } as never,
    undefined, // userProfileService
    undefined, // entitlements
    undefined, // promotionGate
    undefined, // aiModelRepository
    undefined, // goldenCaseRepository
    undefined, // textRequestEnrichment
    undefined, // textAgents
    undefined, // usageLedgerService
    undefined, // computeDevice
    governedPrompts as never,
    undefined, // confirmations
    runMetrics as never,
  );
  return { service, templateRepo, versionRepo, usageCreate, post, get, emit, validateAuthoredPieces, screenAndRegister, order };
}

const PINNED = { provider: 'lm-studio', model: 'medgemma' };
const inline = { content: EDIT, variables: EDIT_VARIABLES };

beforeEach(() => vi.clearAllMocks());

describe('startPromptTemplateTest — inline override (TASK-1085)', () => {
  it('renders the UNSAVED body and its declarations, not the saved row, and marks the ack inline', async () => {
    const { service } = makeService();

    const ack = await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'chest pain' }, dryRun: true, ...PINNED } as never);

    expect(ack.mode).toBe('dry-run');
    expect(ack.assembledPrompt).toBe('Unsaved edit: summarize chest pain for a GP.');
    expect(ack.inline).toBe(true);
  });

  it('screens the inline body WITHOUT registering it, under the template tenant, as the pointer-rendered body', async () => {
    const { service, validateAuthoredPieces, screenAndRegister } = makeService();

    await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: true, ...PINNED } as never);

    expect(screenAndRegister).not.toHaveBeenCalled();
    expect(validateAuthoredPieces).toHaveBeenCalledTimes(1);
    const [tenantId, pieces] = validateAuthoredPieces.mock.calls[0] as [string, Array<{ kind: string; sourceKey: string; text: string }>];
    expect(tenantId).toBe(TENANT);
    expect(pieces.length).toBeGreaterThan(0);
    expect(pieces[0]).toMatchObject({ kind: 'TEMPLATE_BODY', sourceKey: 'body', text: renderPointerMode(EDIT) });
  });

  it('screens BEFORE the generation is submitted to TEXT', async () => {
    const { service, order, post } = makeService();

    const ack = await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: false, ...PINNED } as never);

    expect(ack).toMatchObject({ mode: 'stream', taskId: 'task-9', inline: true });
    expect(order).toEqual(['screen', 'text']);
    expect((post.mock.calls[0][1] as { prompt: string }).prompt).toBe('Unsaved edit: summarize x for a GP.');
  });

  it('a blocking finding is the approve-shaped 409 PROMPT_SCREENING_REFUSED and nothing reaches TEXT', async () => {
    const { service, post } = makeService({ screen: REFUSED });

    const error = await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: false, ...PINNED } as never).catch((e) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({
      reason: 'PROMPT_SCREENING_REFUSED',
      code: 'PROMPT_SCREENING_INJECTION',
      findings: [{ code: 'PROMPT_SCREENING_INJECTION', reason: 'prompt_injection', digest: 'd' }],
    });
    expect(post).not.toHaveBeenCalled();
  });

  it('a dry run is screened too — the author learns about a refusal before spending a real run', async () => {
    const { service } = makeService({ screen: REFUSED });

    await expect(service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: true, ...PINNED } as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('TASK-1131 — names the blocking finding, never the advisory listed before it, and carries the window counts', async () => {
    const { service } = makeService({
      screen: {
        passed: false,
        policyVersion: 'p1',
        digests: ['d'],
        findings: [
          { code: 'PROMPT_INJECTION_ADVISORY', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd', reason: 'advisory' },
          { code: 'PROMPT_SCREENING_UNSAFE', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd', reason: 'off scope', check: 'medical_scope', regions: ['ab'], windows: 5, offScopeWindows: 2 },
        ],
      },
    });

    const error = (await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: true, ...PINNED } as never).catch((caught: unknown) => caught)) as ConflictException;

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ reason: 'PROMPT_SCREENING_REFUSED', code: 'PROMPT_SCREENING_UNSAFE', windows: 5, offScopeWindows: 2 });
  });

  it('an unavailable screen fails closed with 503 PROMPT_SCREENING_UNAVAILABLE', async () => {
    const { service, post } = makeService({ screen: UNAVAILABLE });

    const error = await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: false, ...PINNED } as never).catch((e) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getResponse()).toMatchObject({ code: 'PROMPT_SCREENING_UNAVAILABLE' });
    expect(post).not.toHaveBeenCalled();
  });

  it.each(['none', 'no-validate'] as const)('no screening capability wired (%s) fails closed — an inline body is never run ungoverned', async (registry) => {
    const { service, post } = makeService({ registry });

    const error = await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: false, ...PINNED } as never).catch((e) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getResponse()).toMatchObject({ code: 'PROMPT_SCREENING_UNAVAILABLE' });
    expect(post).not.toHaveBeenCalled();
  });

  it('advisory findings do not block', async () => {
    const { service } = makeService({ screen: ADVISORY });

    await expect(service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: true, ...PINNED } as never)).resolves.toMatchObject({
      inline: true,
    });
  });

  it('never persists the edit: no version minted, no row written', async () => {
    const { service, versionRepo, templateRepo } = makeService();

    await service.startPromptTemplateTest('tpl-1', { inline, variables: { topic: 'x' }, dryRun: false, ...PINNED } as never);

    expect(versionRepo.create).not.toHaveBeenCalled();
    expect(templateRepo.update).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a syntax error in the edit is a 400 before any screening call', async () => {
    const { service, validateAuthoredPieces } = makeService();

    await expect(
      service.startPromptTemplateTest('tpl-1', { inline: { content: 'Broken {{ topic' }, dryRun: true, ...PINNED } as never),
    ).rejects.toBeInstanceOf(ArgumentInvalidException);
    expect(validateAuthoredPieces).not.toHaveBeenCalled();
  });

  it('cannot be combined with a pinned versionNumber', async () => {
    const { service, validateAuthoredPieces } = makeService();

    await expect(
      service.startPromptTemplateTest('tpl-1', { inline, versionNumber: 2, variables: { topic: 'x' }, dryRun: true, ...PINNED } as never),
    ).rejects.toBeInstanceOf(ArgumentInvalidException);
    expect(validateAuthoredPieces).not.toHaveBeenCalled();
  });

  it('keeps the route guards: a cross-tenant template is 404 and nothing is screened', async () => {
    const { service, validateAuthoredPieces } = makeService({ template: template({ tenantId: 'tenant-2' }) });

    await expect(service.startPromptTemplateTest('tpl-1', { inline, dryRun: true, ...PINNED } as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(validateAuthoredPieces).not.toHaveBeenCalled();
  });

  it('keeps the route guards: a caller who cannot mutate the template is 403 and nothing is screened', async () => {
    const { service, validateAuthoredPieces } = makeService({ ability: false });

    await expect(service.startPromptTemplateTest('tpl-1', { inline, dryRun: true, ...PINNED } as never)).rejects.toBeInstanceOf(ForbiddenException);
    expect(validateAuthoredPieces).not.toHaveBeenCalled();
  });

  it('a run without inline is unchanged: no screening, saved body rendered, no inline flag', async () => {
    const { service, validateAuthoredPieces } = makeService();

    const ack = await service.startPromptTemplateTest('tpl-1', { variables: { topic: 'x' }, dryRun: true, ...PINNED } as never);

    expect(ack.assembledPrompt).toBe('Saved body about x.');
    expect(ack.inline).toBeUndefined();
    expect(validateAuthoredPieces).not.toHaveBeenCalled();
  });
});

describe('finalizePromptTemplateTest — inline override (TASK-1085)', () => {
  const finalize = (service: PromptManagementService, extra: Record<string, unknown> = {}) =>
    service.finalizePromptTemplateTest('tpl-1', { taskId: 'task-9', expectedVersion: 4, inline, ...extra } as never);

  it('scores the run but never writes the saved row (no lastTest* stamp, no version bump)', async () => {
    const { service, templateRepo } = makeService();

    const result = await finalize(service);

    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expect(templateRepo.encryptFieldsIntoEntity).not.toHaveBeenCalled();
    expect(result).toMatchObject({ id: 'tpl-1', version: 4, inline: true });
    expect(typeof result.score).toBe('number');
    expect(result.output).toContain('reasonably long generated answer');
  });

  it('scores against the INLINE declarations (variable coverage follows the edit, not the saved row)', async () => {
    const { service } = makeService();

    const result = await finalize(service);

    // The edit declares two variables; the saved row declares one. Coverage is measured on what ran.
    expect(result.metrics).toBeDefined();
    const saved = await finalize(makeService().service, { inline: { content: SAVED, variables: [{ name: 'topic', type: 'string', required: true }] } });
    expect(result.metrics).not.toEqual(saved.metrics);
  });

  it('records the run as a test marked inline, with no version number and no prompt text', async () => {
    const { service, usageCreate } = makeService();

    await finalize(service);

    expect(usageCreate).toHaveBeenCalledTimes(1);
    const record = usageCreate.mock.calls[0][0] as { promptVersionNumber: number | null; metaData: Record<string, unknown> };
    expect(record.promptVersionNumber).toBeNull();
    expect(record.metaData).toMatchObject({ source: 'PROMPT_TEST', inline: true });
    expect(JSON.stringify(record.metaData)).not.toContain('Unsaved edit');
  });

  it('audits the run as a forced-audit READ of the template (nothing on the row changed)', async () => {
    const { service, emit } = makeService();

    await finalize(service);

    const updated = emit.mock.calls.filter(([type]) => type === SysEventType.ResourceUpdated);
    expect(updated).toHaveLength(0);
    const viewed = emit.mock.calls.filter(([type]) => type === SysEventType.ResourceViewed);
    expect(viewed).toHaveLength(1);
    expect(viewed[0][1]).toMatchObject({ resourceId: 'tpl-1', forceAuditLog: true, data: { action: 'test', inline: true } });
    expect(JSON.stringify(viewed[0][1])).not.toContain('Unsaved edit');
  });

  it('cannot be combined with a pinned versionNumber', async () => {
    const { service } = makeService();

    await expect(finalize(service, { versionNumber: 2 })).rejects.toBeInstanceOf(ArgumentInvalidException);
  });

  it('keeps the route guards: a cross-tenant template is 404', async () => {
    const { service, get } = makeService({ template: template({ tenantId: 'tenant-2' }) });

    await expect(finalize(service)).rejects.toBeInstanceOf(NotFoundException);
    expect(get).not.toHaveBeenCalled();
  });
});

describe('listUsageRecords — inline test runs (TASK-1085)', () => {
  it('maps an inline test run`s marker back out, and leaves other rows unmarked', async () => {
    const { service } = makeService();
    const usageRepo = (service as unknown as { promptUsageRecordRepository: { findAll: ReturnType<typeof vi.fn>; count: ReturnType<typeof vi.fn> } })
      .promptUsageRecordRepository;
    const row = (id: string, metaData: unknown) => ({ id, promptTemplateId: 'tpl-1', promptVersionNumber: null, createdAt: new Date(), metaData });
    usageRepo.findAll.mockResolvedValue([row('r1', { source: 'PROMPT_TEST', inline: true }), row('r2', { source: 'PROMPT_TEST' })]);
    usageRepo.count.mockResolvedValue(2);

    const page = await service.listUsageRecords({ promptTemplateId: 'tpl-1' });

    expect(page.data[0].inline).toBe(true);
    expect(page.data[1].inline).toBeUndefined();
  });
});
