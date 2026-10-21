import { describe, expect, it } from 'vitest';
import { type CatalogueBuildInput, type CatalogueModelRow, type CatalogueResidentEntry, buildResidencyCatalogue } from '../residency-catalogue';
import { toReportedModel } from '../residency-agent.client';

/** TASK-1084 — the operator pin and its expiry ride on `residency`, from the runtime's own pin state (closes TASK-1080 C4 F02). */

const GiB = 1024 * 1024 * 1024;

function row(o: Partial<CatalogueModelRow> & { id: string }): CatalogueModelRow {
  return { name: o.id, slug: o.id, sourceUri: `s3://${o.id}`, servedBy: 'stt', format: 'WHISPER_CPP', ...o };
}
function entry(o: Partial<CatalogueResidentEntry>): CatalogueResidentEntry {
  return {
    service: 'stt',
    instance: 'pod',
    modelRef: 'a',
    aiModelId: null,
    aiModelName: null,
    device: 'cuda:0',
    state: 'loaded',
    bytes: null,
    bytesSource: 'unknown',
    inFlight: null,
    requestsPerMin: null,
    p50LatencyMs: null,
    loadedAt: null,
    lastUsedAt: null,
    loadSeconds: null,
    ttlSeconds: null,
    adminPinned: false,
    ...o,
  };
}
const usage = {
  get: () => ({
    agentCount: 0,
    tenantCount: 0,
    liveConsultation: false,
    uses: [],
    consumers: { agents: 0, fallbacks: 0, routingPolicies: 0, pipelineStages: 0, workflowNodes: 0 },
  }),
} as never;

function input(o: Partial<CatalogueBuildInput> = {}): CatalogueBuildInput {
  return {
    now: Date.now(),
    mode: 'shadow',
    reportedAt: 't',
    freshness: { maxAgeSeconds: 1, staleServices: [], oldestReportAt: null } as never,
    headroomPercent: 15,
    devices: [
      { id: 'gpu0', kind: 'gpu' as const, name: 'RTX', totalBytes: 16 * GiB, usedBytes: 4 * GiB, freeBytes: 12 * GiB, utilisationPercent: 1 },
    ],
    staleServices: [],
    entries: [],
    failed: [],
    loading: [],
    catalogue: [],
    modelById: () => undefined,
    usage,
    classify: () => ({ class: 'ON_DEMAND', classSource: 'default', policy: null }),
    observedBytes: () => undefined,
    observedLoadSeconds: () => null,
    recommendations: [],
    ...o,
  };
}
const first = (entries: CatalogueResidentEntry[]) =>
  buildResidencyCatalogue(input({ catalogue: [row({ id: 'a', slug: 'a' })], entries })).services.find((s) => s.service === 'stt')!.models[0];

describe('residency.adminPinned / pinExpiresAt', () => {
  it('an operator-pinned instance reports adminPinned with no expiry when the runtime reports none', () => {
    const model = first([entry({ adminPinned: true })]);
    expect(model.residency).toMatchObject({ adminPinned: true, pinExpiresAt: null });
  });

  it('an unpinned instance reports adminPinned false and no expiry', () => {
    expect(first([entry({ adminPinned: false })]).residency).toMatchObject({ adminPinned: false, pinExpiresAt: null });
  });

  it('carries the expiry the runtime reports for the pin', () => {
    const model = first([entry({ adminPinned: true, pinExpiresAt: '2026-10-21T18:00:00.000Z' })]);
    expect(model.residency).toMatchObject({ adminPinned: true, pinExpiresAt: '2026-10-21T18:00:00.000Z' });
  });

  it('is pinned when ANY copy is pinned; the expiry is set only when every pinned copy reports one (the latest)', () => {
    const copies = (second: string | null) => [
      entry({ instance: 'p1', device: 'cuda:0', adminPinned: true, pinExpiresAt: '2026-10-21T18:00:00.000Z' }),
      entry({ instance: 'p2', device: 'cuda:1', adminPinned: true, pinExpiresAt: second }),
      entry({ instance: 'p3', device: 'cpu', adminPinned: false }),
    ];
    expect(first(copies('2026-10-21T20:00:00.000Z')).residency).toMatchObject({ adminPinned: true, pinExpiresAt: '2026-10-21T20:00:00.000Z' });
    expect(first(copies(null)).residency).toMatchObject({ adminPinned: true, pinExpiresAt: null });
  });

  it('a model that is not resident has no residency block, hence no pin state', () => {
    expect(first([]).residency).toBeNull();
  });
});

describe('agent report -> pin expiry', () => {
  it('parses pin_expires_at from the agent report; absent stays absent', () => {
    expect(toReportedModel({ model_ref: 'a', admin_pinned: true, pin_expires_at: '2026-10-21T18:00:00Z' }).pinExpiresAt).toBe('2026-10-21T18:00:00Z');
    expect(toReportedModel({ model_ref: 'a', admin_pinned: true }).pinExpiresAt).toBeNull();
  });
});
