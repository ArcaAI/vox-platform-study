/**
 * TASK-1182 Phase C (C4) — `AgentService.advancePromptPins`: one agent lineage moves for one prompt
 * approval, through `newVersion` + `publish` (P-12), never twice for one trigger (P-13b), never over
 * an admin's newer active version (P-13c), held unactivated on a failed `warn` verdict (OD-8).
 *
 * `newVersion` / `publish` / `deleteById` are the ordinary paths with their own suites; here they are
 * spied so the orchestration is what is asserted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentTask, ResourceStatusType, WorkflowDefinitionStatus } from '@arcaai/domains';
import { AgentService } from '../agent.service';
import { versionCascadeBaseMoved } from '../../version-cascade/IVersionCascadeQueue';

const TENANT = '50000000-0000-0000-0000-000000000000';
const clsStore: Record<string, unknown> = { tenantId: TENANT, user: { id: 'user-1', roles: [] } };
const mockClsService = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn(), run: vi.fn() };
const mockAgentRepository = {
  findByIdVisible: vi.fn(),
  findAllVersionsBySlug: vi.fn(),
  findOwnActiveBySlug: vi.fn(),
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a-v3',
    tenantId: TENANT,
    slug: 'scribe',
    task: AgentTask.TEXT_GENERATION,
    versionNumber: 3,
    status: WorkflowDefinitionStatus.PUBLISHED,
    isActive: true,
    resourceStatus: ResourceStatusType.ENABLED,
    metaData: null,
    version: 3,
    ...overrides,
  } as never;
}

const provenance = {
  key: 'prompt__t__tpl__v7',
  cause: 'prompt-approved' as const,
  templateId: 'tpl',
  versionNumber: 7,
  triggeredBy: 'u-9',
  jobId: 'prompt__t__tpl__v7',
};

function makeService() {
  const service = new AgentService(
    mockAgentRepository as never,
    {} as never,
    {} as never,
    { emit: vi.fn() } as never,
    mockClsService as never,
    {} as never,
  );
  const newVersion = vi.spyOn(service, 'newVersion').mockResolvedValue({ id: 'a-v4', versionNumber: 4 } as never);
  const publish = vi.spyOn(service, 'publish').mockResolvedValue({ id: 'a-v4', versionNumber: 4 } as never);
  const deleteById = vi.spyOn(service, 'deleteById').mockResolvedValue({} as never);
  return { service, newVersion, publish, deleteById };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAgentRepository.findByIdVisible.mockResolvedValue(row());
  mockAgentRepository.findAllVersionsBySlug.mockResolvedValue([row()]);
  mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(row());
});

describe('advancePromptPins', () => {
  it('AC-4: branches the ACTIVE version and publishes it activated, carrying the provenance', async () => {
    const { service, newVersion, publish } = makeService();
    const result = await service.advancePromptPins('a-v3', { provenance, activate: true });
    expect(newVersion).toHaveBeenCalledWith('a-v3', {}, { cascade: provenance });
    expect(publish).toHaveBeenCalledWith('a-v4', { activate: true }, { cascade: provenance, expectedBase: { id: 'a-v3', version: 3 } });
    expect(result).toEqual({ outcome: 'moved', id: 'a-v4', versionNumber: 4 });
  });

  it('AC-6 (OD-8): a held move publishes WITHOUT activating; the previous version stays active', async () => {
    const { service, publish } = makeService();
    const result = await service.advancePromptPins('a-v3', { provenance, activate: false });
    expect(publish).toHaveBeenCalledWith('a-v4', { activate: false }, { cascade: provenance, expectedBase: { id: 'a-v3', version: 3 } });
    expect(result).toEqual({ outcome: 'held', id: 'a-v4', versionNumber: 4 });
  });

  it('AC-11 (P-13b): a retry finds the version already carrying the trigger key and writes nothing', async () => {
    mockAgentRepository.findAllVersionsBySlug.mockResolvedValue([
      row({ id: 'a-v4', versionNumber: 4, metaData: { versionCascade: { key: provenance.key } } }),
      row(),
    ]);
    const { service, newVersion, publish } = makeService();
    const result = await service.advancePromptPins('a-v3', { provenance, activate: true });
    // Review C1 — the version this trigger made is the active one, so the job still runs the workflow step.
    expect(result).toEqual({ outcome: 'noop', id: 'a-v4', versionNumber: 4, active: true });
    expect(newVersion).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('AC-C3 (P-13c, review C2): publish refuses because the base moved inside its write → the draft is withdrawn, base-moved', async () => {
    const { service, publish, deleteById } = makeService();
    publish.mockRejectedValue(versionCascadeBaseMoved('scribe'));
    const result = await service.advancePromptPins('a-v3', { provenance, activate: true });
    expect(result).toEqual({ outcome: 'base-moved' });
    expect(deleteById).toHaveBeenCalledWith('a-v4');
  });

  it('review C1: a retry whose earlier version was HELD reports it as not active', async () => {
    mockAgentRepository.findAllVersionsBySlug.mockResolvedValue([
      row({ id: 'a-v4', versionNumber: 4, isActive: false, metaData: { versionCascade: { key: provenance.key } } }),
      row(),
    ]);
    const { service } = makeService();
    expect(await service.advancePromptPins('a-v3', { provenance, activate: true })).toEqual({
      outcome: 'noop',
      id: 'a-v4',
      versionNumber: 4,
      active: false,
    });
  });

  it('a base that is no longer active is base-moved before anything is written', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(row({ isActive: false }));
    const { service, newVersion } = makeService();
    expect(await service.advancePromptPins('a-v3', { provenance, activate: true })).toEqual({ outcome: 'base-moved' });
    expect(newVersion).not.toHaveBeenCalled();
  });

  it('AC-C7: a publish refused by a gate withdraws the draft and rethrows; the lineage keeps its version', async () => {
    const { service, publish, deleteById } = makeService();
    // A real refusal (review C3: an UNAVAILABLE guardrail is transient, not a refusal).
    publish.mockRejectedValue(Object.assign(new Error('blocked'), { response: { code: 'PROMPT_VERSION_UNPINNED' } }));
    await expect(service.advancePromptPins('a-v3', { provenance, activate: true })).rejects.toThrow('blocked');
    expect(deleteById).toHaveBeenCalledWith('a-v4');
  });

  it('AC-10: a base in another tenant is 404 (loadOwned), nothing is written', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(null);
    const { service, newVersion } = makeService();
    await expect(service.advancePromptPins('a-v3', { provenance, activate: true })).rejects.toMatchObject({ status: 404 });
    expect(newVersion).not.toHaveBeenCalled();
  });
});
