/**
 * TASK-1182 Phase C (C5) — `WorkflowDefinitionService.advanceAgentPins`: a workflow whose
 * `core.agent` node FOLLOWS the active agent version moves when that agent is activated (AC-7).
 *
 * The move is a new version whose AUTHORED graph is the active version's, unchanged (C-F6): a
 * `follow-active` node carries no number, so the ordinary publish freezes the agent version that is
 * active now. It runs the real `publishEntity` here (the publish-pins harness), so every gate runs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SysEventType, WorkflowDefinitionStatus } from '@arcaai/domains';
import type { CompiledWorkflowConfig } from '@arcaai/workflow-contract';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { WorkflowDefinitionService } from '../workflow-definition.service';
import { WORKFLOWS_EMIT_DATA_CONTRACT_KEY } from '../../settings-registry/descriptors/workflow-definitions.descriptors';

const TX = { __tx: true };
const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockEventEmitter = { emit: vi.fn() };
const mockRepository = {
  findById: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateWithVersion: vi.fn(),
  softDelete: vi.fn(),
  findMaxVersionNumber: vi.fn(),
  findPublishedBySlug: vi.fn(),
  findAllVersionsBySlug: vi.fn(),
};
const mockDatabaseService = { baseClient: { $transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(TX)) } };
const mockAgentRepository = { findPublishedActiveBySlug: vi.fn(), findPublishedVisibleBySlugVersion: vi.fn(), findAllVersionsBySlug: vi.fn() };
const mockSettings = { resolvePlatform: vi.fn() };

const graph = () => ({
  version: 1,
  nodes: [
    { id: 't1', type: 'core.trigger', config: { kinds: ['api'] }, position: { x: 0, y: 0 } },
    { id: 'a_float', type: 'core.agent', config: { agentRef: { slug: 'summarizer' } }, position: { x: 1, y: 0 } },
    { id: 'a_pinned', type: 'core.agent', config: { agentRef: { slug: 'coder', versionNumber: 2 } }, position: { x: 1, y: 1 } },
    { id: 'o1', type: 'core.output', config: { protocols: ['http'] }, position: { x: 2, y: 0 } },
  ],
  edges: [
    { id: 'e1', from: 't1', to: 'a_float', fromPort: 'out', toPort: 'context' },
    { id: 'e2', from: 't1', to: 'a_pinned', fromPort: 'out', toPort: 'context' },
    { id: 'e3', from: 'a_float', to: 'o1', fromPort: 'out', toPort: 'in' },
  ],
});

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'wf-v3',
  tenantId: 'tenant-1',
  slug: 'agent_note',
  name: 'Agent Note',
  description: null,
  paletteKey: 'core',
  versionNumber: 3,
  parentVersionId: null,
  status: WorkflowDefinitionStatus.PUBLISHED,
  graph: graph(),
  graphChecksum: 'c1',
  compiledConfig: null,
  compiledConfigChecksum: null,
  registryChecksum: null,
  validationReport: null,
  needsReview: false,
  validatedAt: null,
  publishedAt: new Date('2026-10-04T00:00:00Z'),
  deprecatedAt: null,
  isActive: true,
  resourceStatus: 'ENABLED',
  metaData: null,
  createdAt: new Date('2026-10-04T00:00:00Z'),
  updatedAt: new Date('2026-10-04T00:00:00Z'),
  version: 1,
  tags: [],
  hasChanges: false,
  changes: {},
  ...overrides,
});

const agentRow = (slug: string, versionNumber: number) => ({
  id: `${slug}-v${versionNumber}`,
  slug,
  versionNumber,
  task: 'TEXT_GENERATION',
  instruction: null,
  compiledConfig: null,
  outputSchema: null,
});

function makeService(): WorkflowDefinitionService {
  return new WorkflowDefinitionService(
    mockRepository as never,
    mockEventEmitter as never,
    mockClsService as never,
    mockDatabaseService as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mockAgentRepository as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mockSettings as never,
  );
}

const provenance = {
  key: 'agent__tenant-1__summarizer__v4__r9',
  cause: 'agent-activated' as const,
  slug: 'summarizer',
  versionNumber: 4,
  triggeredBy: 'u-9',
  jobId: 'agent__tenant-1__summarizer__v4__r9',
};

/** The rows `create` was handed, keyed by the minted id. */
const created = new Map<string, Record<string, unknown>>();

/** The id the minted version got (the entity mints it). */
function mintedId(): string {
  return (mockRepository.create.mock.calls[0][0] as { id: string }).id;
}

function publishedWrite(): Record<string, unknown> & { compiledConfig: CompiledWorkflowConfig } {
  const call = mockRepository.update.mock.calls.find((c) => c[0] === mintedId());
  return call?.[1] as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  created.clear();
  mockClsService.get.mockImplementation((key: string) => {
    if (key === 'tenantId') return 'tenant-1';
    if (key === 'user') return { id: 'u-9', roles: [] };
    return undefined;
  });
  mockDatabaseService.baseClient.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(TX));
  mockSettings.resolvePlatform.mockReturnValue({ key: WORKFLOWS_EMIT_DATA_CONTRACT_KEY, value: false, source: 'code-default' });
  mockRepository.findMaxVersionNumber.mockResolvedValue(3);
  mockRepository.findAllVersionsBySlug.mockResolvedValue([row()]);
  mockRepository.findPublishedBySlug.mockResolvedValue(row());
  mockRepository.create.mockImplementation(async (entity: Record<string, unknown>) => {
    // The factory's entity, as the repository hands it back (its id is minted by the entity).
    created.set(entity.id as string, entity);
    return entity;
  });
  mockRepository.findById.mockImplementation(async (id: string) => (id === 'wf-v3' ? row() : (created.get(id) ?? null)));
  mockRepository.update.mockImplementation(async (_id: string, entity: unknown) => entity);
  mockRepository.updateWithVersion.mockImplementation(async (_id: string, entity: unknown) => entity);
  mockRepository.softDelete.mockImplementation(async (id: string) => ({ ...created.get(id), id }));
  mockAgentRepository.findPublishedActiveBySlug.mockImplementation(async (_t: string, slug: string) =>
    slug === 'summarizer' ? agentRow('summarizer', 4) : slug === 'coder' ? agentRow('coder', 5) : null,
  );
  mockAgentRepository.findPublishedVisibleBySlugVersion.mockImplementation(async (_t: string, slug: string, version: number) =>
    slug === 'coder' && version === 2 ? agentRow('coder', 2) : null,
  );
  mockAgentRepository.findAllVersionsBySlug.mockResolvedValue([]);
});

describe('advanceAgentPins (AC-7, P-12)', () => {
  it('mints v4 from the ACTIVE version`s graph unchanged, publishes and activates it; the follow-active node now pins the active agent', async () => {
    const result = await makeService().advanceAgentPins('wf-v3', { provenance });

    expect(result).toEqual({ outcome: 'moved', id: mintedId(), versionNumber: 4 });
    const minted = mockRepository.create.mock.calls[0][0] as Record<string, unknown>;
    expect(minted).toMatchObject({ slug: 'agent_note', versionNumber: 4, parentVersionId: 'wf-v3' });
    expect(minted.graph).toEqual(graph());
    const written = publishedWrite();
    expect(written).toMatchObject({ status: WorkflowDefinitionStatus.PUBLISHED, isActive: true });
    const nodes = written.compiledConfig.stages.flatMap((stage) => stage.nodes);
    expect(nodes.find((n) => n.nodeId === 'a_float')?.config).toMatchObject({
      agentRef: { slug: 'summarizer', versionNumber: 4, versionPolicy: 'follow-active' },
    });
    // Review C4 — the base is demoted by compare-and-set on its `_version`, on the TRANSACTION client.
    const cas = mockRepository.updateWithVersion.mock.calls.find(([id]) => id === 'wf-v3') as unknown as [
      string,
      { isActive: boolean },
      number,
      unknown,
    ];
    expect(cas[1].isActive).toBe(false);
    expect(cas[2]).toBe(1);
    expect(cas[3]).toBe(TX);
    // A pinned node is not touched.
    expect(nodes.find((n) => n.nodeId === 'a_pinned')?.config).toMatchObject({
      agentRef: { slug: 'coder', versionNumber: 2, versionPolicy: 'pinned' },
    });
  });

  it('P-18: the new version records its provenance, and both sys-events carry the cascade tag', async () => {
    await makeService().advanceAgentPins('wf-v3', { provenance });

    expect(publishedWrite().metaData).toEqual({ versionCascade: expect.objectContaining({ ...provenance, at: expect.any(String) }) });
    const tag = { cascade: { key: provenance.key, cause: 'agent-activated' } };
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(SysEventType.ResourceCreated, expect.objectContaining({ data: expect.objectContaining(tag) }));
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({ data: expect.objectContaining({ action: 'publish', ...tag }) }),
    );
  });

  it('P-15: an open admin draft is left alone and does not refuse the move (no OPEN_DRAFT_EXISTS)', async () => {
    const draft = row({ id: 'wf-v4', versionNumber: 4, status: WorkflowDefinitionStatus.DRAFT, isActive: false });
    mockRepository.findAllVersionsBySlug.mockResolvedValue([draft, row()]);
    mockRepository.findMaxVersionNumber.mockResolvedValue(4);

    const result = await makeService().advanceAgentPins('wf-v3', { provenance });

    expect(result).toMatchObject({ outcome: 'moved', versionNumber: 5 });
    expect(mockRepository.update.mock.calls.some((call) => call[0] === 'wf-v4')).toBe(false);
  });

  it('AC-11 (P-13b): a retry finds the version carrying the trigger key and writes nothing', async () => {
    mockRepository.findAllVersionsBySlug.mockResolvedValue([
      row({ id: 'wf-v4', versionNumber: 4, metaData: { versionCascade: { key: provenance.key } } }),
      row(),
    ]);

    expect(await makeService().advanceAgentPins('wf-v3', { provenance })).toEqual({ outcome: 'noop', id: 'wf-v4', versionNumber: 4 });
    expect(mockRepository.create).not.toHaveBeenCalled();
  });

  it('AC-C3 (P-13c, review C4): the base moved → the CAS inside the publish transaction refuses, the minted draft is withdrawn', async () => {
    mockRepository.updateWithVersion.mockImplementation(async (id: string) => {
      if (id === 'wf-v3') throw new OptimisticConcurrencyException('WorkflowDefinition', 'wf-v3', { expectedVersion: 1 } as never);
      return undefined;
    });

    expect(await makeService().advanceAgentPins('wf-v3', { provenance })).toEqual({ outcome: 'base-moved' });
    // Nothing was demoted outside the CAS.
    expect(mockRepository.update.mock.calls.some((call) => call[0] === 'wf-v3')).toBe(false);
    expect(mockRepository.softDelete).toHaveBeenCalledWith(mintedId(), 'u-9');
  });

  it('a base that is not the active published version is base-moved before anything is written', async () => {
    mockRepository.findById.mockResolvedValue(row({ isActive: false }));

    expect(await makeService().advanceAgentPins('wf-v3', { provenance })).toEqual({ outcome: 'base-moved' });
    expect(mockRepository.create).not.toHaveBeenCalled();
  });

  it('AC-C7: a blocking publish finding withdraws the minted draft and rethrows; the active version stays', async () => {
    mockAgentRepository.findPublishedActiveBySlug.mockResolvedValue(null); // AGENT_PIN_UNRESOLVED

    await expect(makeService().advanceAgentPins('wf-v3', { provenance })).rejects.toMatchObject({ status: 400 });
    expect(mockRepository.softDelete).toHaveBeenCalledWith(mintedId(), 'u-9');
    expect(mockRepository.update.mock.calls.some((call) => call[0] === 'wf-v3')).toBe(false);
  });

  it('AC-10: a base in another tenant is 404, nothing is written', async () => {
    mockRepository.findById.mockResolvedValue(row({ tenantId: 'tenant-2' }));

    await expect(makeService().advanceAgentPins('wf-v3', { provenance })).rejects.toMatchObject({ status: 404 });
    expect(mockRepository.create).not.toHaveBeenCalled();
  });
});
