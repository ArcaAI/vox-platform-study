/**
 * TASK-1094 M13 — a host agent that did not answer leaves its rows `unknown`, never "not loaded".
 *
 * Root cause: `modelRow` resolved `not_loaded` for any row with no resident entry, loading op or
 * failure — so an LM Studio agent that never reported (or went silent past the 30 s stale window)
 * made every one of its models read "pinned but not loaded" with a cold-load warning.
 */
import { describe, expect, it } from 'vitest';
import {
  type CatalogueBuildInput,
  type CatalogueModelRow,
  type CatalogueResidentEntry,
  actionsFor,
  buildResidencyCatalogue,
} from '../residency-catalogue';

const GiB = 1024 ** 3;

function row(o: Partial<CatalogueModelRow> & { id: string }): CatalogueModelRow {
  return { name: o.id, slug: o.id, sourceUri: `s3://${o.id}`, servedBy: 'lm-studio', provider: 'lm-studio', format: 'GGUF', wireModelId: o.id, ...o };
}
function entry(o: Partial<CatalogueResidentEntry>): CatalogueResidentEntry {
  return {
    service: 'lm-studio', instance: 'pod', modelRef: 'x', aiModelId: null, aiModelName: null, device: 'multi', state: 'loaded', bytes: null,
    bytesSource: 'unknown', inFlight: null, requestsPerMin: null, p50LatencyMs: null, loadedAt: null, lastUsedAt: null, loadSeconds: null,
    ttlSeconds: null, adminPinned: false, ...o,
  };
}
const usage = { get: () => ({ agentCount: 0, tenantCount: 0, liveConsultation: false, uses: [], consumers: { agents: 0, fallbacks: 0, routingPolicies: 0, pipelineStages: 0, workflowNodes: 0 } }) } as never;
function input(o: Partial<CatalogueBuildInput> = {}): CatalogueBuildInput {
  return {
    now: Date.now(), mode: 'shadow', reportedAt: 't', freshness: { maxAgeSeconds: 1, staleServices: [], oldestReportAt: null } as never,
    headroomPercent: 15,
    devices: [{ id: 'gpu0', kind: 'gpu' as const, name: 'RTX', totalBytes: 16 * GiB, usedBytes: GiB, freeBytes: 15 * GiB, utilisationPercent: 1 }],
    staleServices: [], entries: [], failed: [], loading: [], catalogue: [], modelById: () => undefined, usage,
    classify: () => ({ class: 'ON_DEMAND', classSource: 'default', policy: null }),
    observedBytes: () => undefined, observedLoadSeconds: () => null, recommendations: [], ...o,
  };
}
const lm = (r: ReturnType<typeof buildResidencyCatalogue>) => r.services.find((s) => s.service === 'lm-studio')!;

describe('catalogue status when the host agent did not answer (M13)', () => {
  it('a row with no evidence on a stale service is `unknown`, not `not_loaded`', () => {
    const view = buildResidencyCatalogue(input({ catalogue: [row({ id: 'gemma' })], staleServices: ['lm-studio'] }));
    expect(lm(view).reachable).toBe(false);
    expect(lm(view).models[0].status).toBe('unknown');
  });

  it('the same row on a service that answered stays `not_loaded`', () => {
    const view = buildResidencyCatalogue(input({ catalogue: [row({ id: 'gemma' })] }));
    expect(lm(view).models[0].status).toBe('not_loaded');
  });

  it('a resident entry on a stale service keeps its last known `loaded` state', () => {
    const view = buildResidencyCatalogue(
      input({ catalogue: [row({ id: 'gemma' })], staleServices: ['lm-studio'], entries: [entry({ modelRef: 'gemma' })] }),
    );
    expect(lm(view).models[0].status).toBe('loaded');
  });

  it('a recorded failure or a running load outranks `unknown`', () => {
    const failed = buildResidencyCatalogue(
      input({
        catalogue: [row({ id: 'gemma' })],
        staleServices: ['lm-studio'],
        failed: [{ service: 'lm-studio', modelRef: 'gemma', aiModelId: null, aiModelName: null, error: { code: 'E', message: 'm', at: null } }],
      }),
    );
    expect(lm(failed).models[0].status).toBe('failed');
    const loading = buildResidencyCatalogue(
      input({ catalogue: [row({ id: 'gemma' })], staleServices: ['lm-studio'], loading: [{ service: 'lm-studio', modelRef: 'gemma' }] }),
    );
    expect(lm(loading).models[0].status).toBe('loading');
  });

  it('offers no Load / Unload for an unknown row, only the policy edit', () => {
    expect(actionsFor('lm-studio', 'unknown', 'gemma', 'ai-1')).toEqual(['edit_policy']);
    expect(actionsFor('lm-studio', 'not_loaded', 'gemma', 'ai-1')).toEqual(['load', 'edit_policy']);
  });
});
