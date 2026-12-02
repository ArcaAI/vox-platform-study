/**
 * TASK-1188 J5 — `ModelUsageReader.referrersOf` covers WORKFLOW DEFINITIONS that bind the model:
 * directly (a node names it by `modelSlug`, at any depth), or through an agent bound to it (a node's
 * `agentRef.slug` names, in the SAME tenant, an agent whose primary or fallback is the model).
 *
 * Boundaries mocked: the six repositories (I/O).
 */
import { describe, expect, it, vi } from 'vitest';
import { ResourceStatusType } from '@arcaai/domains';
import { ModelUsageReader } from '../model-usage.reader';

const T1 = 'tenant-1';
const T2 = 'tenant-2';
const MODEL = { id: 'm-1', slug: 'gemma' };

const wf = (id: string, tenantId: string, nodes: Array<Record<string, unknown>>) => ({
  id,
  tenantId,
  slug: id,
  name: `Flow ${id}`,
  versionNumber: 1,
  graph: { nodes: nodes.map((config, i) => ({ id: `n${i}`, type: 'step', config })) },
});

function reader(workflows: unknown[]) {
  const agents = {
    findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => {
      if (filters.modelId === 'm-1') return [{ id: 'ag-1', tenantId: T1, name: 'Scribe', slug: 'scribe', versionNumber: 2 }];
      if (filters.id) return [{ id: 'ag-fb', tenantId: T2, name: 'Summariser', slug: 'summariser', versionNumber: 1 }];
      return [];
    }),
  };
  const fallbacks = { findAll: vi.fn(async () => [{ id: 'fb-1', tenantId: T2, agentId: 'ag-fb', priority: 1 }]) };
  const empty = { findAll: vi.fn(async () => []) };
  const workflowRepo = { findAll: vi.fn(async () => workflows) };
  return {
    reader: new ModelUsageReader(agents as never, fallbacks as never, empty as never, empty as never, empty as never, workflowRepo as never),
    workflowRepo,
  };
}

describe('TASK-1188 J5 ModelUsageReader — workflow referrers', () => {
  it('a workflow naming the model by modelSlug (nested) is a referrer in its tenant', async () => {
    const { reader: r } = reader([wf('wf-direct', T2, [{ policies: [{ judge: { modelSlug: 'gemma' } }] }])]);
    const refs = (await r.referrersOf(MODEL)).filter((ref) => ref.kind === 'workflow');
    expect(refs).toEqual([{ kind: 'workflow', tenantId: T2, id: 'wf-direct', name: 'Flow wf-direct (wf-direct v1)' }]);
  });

  it('a workflow reaching the model through an agent (primary or fallback) of the SAME tenant is a referrer', async () => {
    const { reader: r } = reader([
      wf('wf-primary', T1, [{ agentRef: { slug: 'scribe' } }]),
      wf('wf-fallback', T2, [{ agentRef: { slug: 'summariser', versionNumber: 1 } }]),
      // Same agent slug, another tenant: that tenant's `scribe` is a different agent.
      wf('wf-foreign', T2, [{ agentRef: { slug: 'scribe' } }]),
      wf('wf-unrelated', T1, [{ modelSlug: 'other-model' }, { agentRef: { slug: 'nobody' } }]),
    ]);
    const refs = (await r.referrersOf(MODEL)).filter((ref) => ref.kind === 'workflow');
    expect(refs.map((ref) => [ref.tenantId, ref.id]).sort()).toEqual([
      [T1, 'wf-primary'],
      [T2, 'wf-fallback'],
    ]);
    expect(refs.find((ref) => ref.id === 'wf-primary')?.name).toContain('via agent scribe');
  });

  it('a workflow is listed once even when it binds the model several ways', async () => {
    const { reader: r } = reader([wf('wf-both', T1, [{ modelSlug: 'gemma' }, { agentRef: { slug: 'scribe' } }])]);
    expect((await r.referrersOf(MODEL)).filter((ref) => ref.kind === 'workflow')).toHaveLength(1);
  });

  it('reads only non-deleted workflow definitions, in bounded pages', async () => {
    const { reader: r, workflowRepo } = reader([]);
    await r.referrersOf(MODEL);
    expect(workflowRepo.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ filters: { resourceStatus: { not: ResourceStatusType.DELETED } }, page: 1, limit: expect.any(Number) }),
    );
  });
});
