/**
 * TASK-1166 OD-5 + AC-C2/C3 — tiers 2 and 3 of the inference chain: every live task default of the
 * tenant tier, then of the SYSTEM tier (each capped at 3, in serving order), de-duplicated, and a
 * model the tenant may not use is skipped at BOTH tiers, the platform default included.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { TaskSelectionVetoedError } from '../../ai-routing-policy/task-selection-veto';
import { resolveTaskDefaultModels } from '../inference-chain';
import { permissiveModelGate } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = 'tenant-1';
const ent = (id: string, tenantId = SYSTEM_TENANT_ID, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  sourceUri: id,
  wireModelId: id,
  format: 'GGUF',
  provider: 'lm-studio',
  tenantId,
  limitedToPlans: [],
  resourceStatus: 'ENABLED',
  ...over,
});

const logger = { warn: vi.fn() };

function routing(tenant: unknown[], system: unknown[]) {
  return {
    resolveDefault: vi.fn(),
    resolveOrderedDefaults: vi.fn(async (_t: string, _k: string, { tier }: { tier: string }) =>
      tier === 'tenant' ? { source: tenant.length ? 'tenant' : null, models: tenant } : { source: system.length ? 'system' : null, models: system },
    ),
  };
}

describe('TASK-1166 resolveTaskDefaultModels — ordered', () => {
  it('serves every tenant default, then every platform default, in order, without repeating a model', async () => {
    const r = routing([ent('t1', TENANT), ent('t2', TENANT)], [ent('s1'), ent('t1', TENANT), ent('s2')]);
    const out = await resolveTaskDefaultModels(r as never, TENANT, 'text.generation', logger, { gate: permissiveModelGate() });
    expect(out.map((d) => [d.kind, d.model.slug])).toEqual([
      ['tenant-default', 't1'],
      ['tenant-default', 't2'],
      ['platform-default', 's1'],
      ['platform-default', 's2'],
    ]);
    expect(r.resolveDefault).not.toHaveBeenCalled();
    expect(r.resolveOrderedDefaults).toHaveBeenCalledWith(TENANT, 'text.generation', { tier: 'tenant' });
    expect(r.resolveOrderedDefaults).toHaveBeenCalledWith(TENANT, 'text.generation', { tier: 'system' });
  });

  it('skips a model the gate refuses at both tiers, so the next default serves (platform default included)', async () => {
    const r = routing([ent('own-off', TENANT)], [ent('pro-only'), ent('everyone')]);
    const gate = {
      check: vi.fn(async (model: { slug: string }) =>
        model.slug === 'pro-only' ? { available: false, reason: 'NOT_IN_PLAN' } : model.slug === 'own-off' ? { available: false, reason: 'CONNECTION_SUSPENDED' } : { available: true },
      ),
    };
    const out = await resolveTaskDefaultModels(r as never, TENANT, 'text.generation', logger, { gate: gate as never, service: 'llm' });
    expect(out.map((d) => d.model.slug)).toEqual(['everyone']);
    expect(gate.check).toHaveBeenCalledWith(expect.objectContaining({ slug: 'pro-only' }), 'llm');
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ modelSlug: 'pro-only', reason: 'NOT_IN_PLAN' }));
  });

  it("a tenant that vetoed its own election refuses both tiers (TASK-1150 AC-24 unchanged)", async () => {
    const r = routing([], [ent('s1')]);
    r.resolveOrderedDefaults.mockRejectedValueOnce(new TaskSelectionVetoedError(TENANT, 'text.generation'));
    expect(await resolveTaskDefaultModels(r as never, TENANT, 'text.generation', logger, { gate: permissiveModelGate() })).toEqual([]);
  });

  it('a reader without the ordered read keeps the one-row-per-tier behaviour', async () => {
    const r = {
      resolveDefault: vi.fn(async (_t: string, _k: string, o: { noWiden?: boolean }) => (o.noWiden ? { source: null, model: null } : { source: 'system', model: ent('s1') })),
    };
    const out = await resolveTaskDefaultModels(r as never, TENANT, 'stt.transcribe', logger, { gate: permissiveModelGate() });
    expect(out.map((d) => [d.kind, d.model.slug])).toEqual([['platform-default', 's1']]);
  });
});
