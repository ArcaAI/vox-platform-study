import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ForbiddenException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { PrometheusSample } from '../../../platform-metrics/prometheus-query.service';
import type { VllmAutoscaleView } from '../../autoscale/IVllmAutoscaleService';
import type { ModelResidencyServiceRow } from '../dto/services-overview.dto';
import { SERVICES_OVERVIEW_PROMQL, ModelResidencyServicesOverviewService } from '../services-overview.service';

/**
 * TASK-1178 C-2 (AC-3) — the services read model composes the vLLM fleet, the residency view, the
 * HOPE service health, the readiness snapshot and Prometheus load into one row per service, model
 * servers first, in the frozen fixture's order and keys.
 */

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../tests/contracts/model-residency-services.fixture.json'), 'utf8'));
const ROWS: ModelResidencyServiceRow[] = FIXTURE.response.data;
const row = (key: string) => ROWS.find((r) => r.key === key)!;
const NOW = '2026-11-03T09:00:00Z';
const MiB = 1024 * 1024;

const replica = (pod: string, loading: string[] = []) => ({ pod, loading, reloading: [], unloading: [], loaded: [] });
const VLLM_VIEW = {
  heartbeat: 'live',
  pools: [
    {
      pool: 'asr',
      acceptedKinds: ['asr'],
      vramBudgetGiB: 10,
      replicas: [replica('hope-vllm-asr-gpu0-a'), replica('hope-vllm-asr-gpu1-a')],
      models: [
        {
          modelRef: 'whisper-large-v3',
          evicted: false,
          replicas: [
            { pod: 'hope-vllm-asr-gpu0-a', status: 'loaded' },
            { pod: 'hope-vllm-asr-gpu1-a', status: 'loaded' },
          ],
        },
      ],
    },
    {
      pool: 'chat',
      acceptedKinds: ['llm'],
      vramBudgetGiB: 22,
      replicas: [replica('hope-vllm-chat-gpu1-a', ['qwen-row:1'])],
      models: [{ modelRef: 'qwen3-8b', evicted: false, replicas: [{ pod: 'hope-vllm-chat-gpu1-a', status: 'loading' }] }],
    },
  ],
};
const PLACEMENT = { asr: { instances: [{ gpu: 0, replicas: 1 }, { gpu: 1, replicas: 1 }] }, chat: { instances: [{ gpu: 1, replicas: 1 }] } };

const residencyModel = (service: string, modelRef: string, device: string, bytes: number | null, state = 'loaded') => ({
  service,
  modelRef,
  device,
  bytes,
  state,
});
const RESIDENCY_VIEW = {
  freshness: { staleServices: ['nlp'] },
  models: [
    residencyModel('lm-studio', 'gemma-4-e2b-it-qat', 'gpu0', 5000 * MiB),
    residencyModel('lm-studio', 'medgemma-7b-q4', 'gpu0', 4011 * MiB),
    residencyModel('tts', 'kokoro-82m', 'gpu1', 1229 * MiB),
    residencyModel('nlp', 'gliner-medical-ner', 'gpu0', null),
  ],
};

const hope = (id: string, status: string, checkedAt = NOW, models: Array<{ id: string; slug: string }> = []) => ({ id, status, checkedAt, models });
const HOPE = {
  services: [
    hope('stt', 'HEALTHY'),
    hope('stt-worker', 'HEALTHY'),
    hope('nlp', 'HEALTHY', '2026-11-03T08:57:00Z'),
    hope('guardrail', 'HEALTHY', NOW, [{ id: 'g1', slug: 'gliner2-guardrails-pii-multi' }]),
    hope('tts', 'HEALTHY'),
  ],
  checkedAt: NOW,
};
const SNAPSHOT = {
  checkedAt: NOW,
  engines: [
    { provider: 'lm-studio', baseUrlHost: 'lab.lmstudio.internal', status: 'up' },
    { provider: 'ollama', baseUrlHost: 'gpu-2.ollama.internal', status: 'down' },
  ],
  services: [
    { key: 'text', healthy: true, lastSeenAt: NOW },
    { key: 'harness', healthy: true, lastSeenAt: NOW },
  ],
  models: {
    g1: { id: 'g1', slug: 'gliner2-guardrails-pii-multi', provider: 'built-in', readiness: 'ready' },
    o1: { id: 'o1', slug: 'llama-guard-4', provider: 'ollama', readiness: 'engine_down' },
  },
};

const s = (metric: Record<string, string>, value: number): PrometheusSample => ({ metric, value });
const PROM: Record<string, PrometheusSample[]> = {
  [SERVICES_OVERVIEW_PROMQL.vllmRps]: [s({ service: 'hope-vllm-asr-gpu0' }, 5.3), s({ service: 'hope-vllm-asr-gpu1' }, 5.3)],
  [SERVICES_OVERVIEW_PROMQL.reqPerMin]: [
    s({ job: 'tts' }, 4),
    s({ job: 'nlp' }, 22),
    s({ job: 'guardrail' }, 61),
    s({ job: 'text' }, 140),
    s({ job: 'harness' }, 12),
  ],
  [SERVICES_OVERVIEW_PROMQL.vllmInflight]: [s({ service: 'hope-vllm-asr-gpu0' }, 4), s({ service: 'hope-vllm-asr-gpu1' }, 3)],
  [SERVICES_OVERVIEW_PROMQL.vllmInflightLimit]: [s({ service: 'hope-vllm-asr-gpu0' }, 4), s({ service: 'hope-vllm-asr-gpu1' }, 4)],
  [SERVICES_OVERVIEW_PROMQL.sttSessions]: [s({}, 18)],
  [SERVICES_OVERVIEW_PROMQL.workerJobs]: [s({}, 3)],
  [SERVICES_OVERVIEW_PROMQL.replicasReady]: [
    ['hope-lmstudio', 1],
    ['hope-tts', 1],
    ['hope-stt', 2],
    ['hope-stt-worker', 1],
    ['hope-nlp', 1],
    ['hope-guardrail', 2],
    ['hope-text', 2],
    ['hope-harness', 1],
  ].map(([deployment, v]) => s({ deployment: deployment as string }, v as number)),
  [SERVICES_OVERVIEW_PROMQL.replicasDesired]: [
    ['hope-lmstudio', 1],
    ['hope-tts', 1],
    ['hope-stt', 2],
    ['hope-stt-worker', 1],
    ['hope-nlp', 1],
    ['hope-guardrail', 2],
    ['hope-text', 2],
    ['hope-harness', 1],
  ].map(([deployment, v]) => s({ deployment: deployment as string }, v as number)),
  [SERVICES_OVERVIEW_PROMQL.cpuRequests]: [
    s({ pod: 'hope-tts-5d4f-a1' }, 2),
    s({ pod: 'hope-stt-7c9d-a1' }, 4),
    s({ pod: 'hope-stt-7c9d-b2' }, 4),
    s({ pod: 'hope-stt-worker-6b8c-a1' }, 4),
    s({ pod: 'hope-nlp-5f6a-a1' }, 6),
    s({ pod: 'hope-guardrail-4e5d-a1' }, 2),
    s({ pod: 'hope-guardrail-4e5d-b2' }, 2),
    s({ pod: 'hope-text-3c4b-a1' }, 1),
    s({ pod: 'hope-text-3c4b-b2' }, 1),
    s({ pod: 'hope-harness-2a3b-a1' }, 2),
  ],
};

/** SYSTEM-tier self-hosted provider connections (`list('llm', SYSTEM)`); slugs are the CONNECTION slugs. */
const conn = (over: Record<string, unknown>) => ({ service: 'llm', tenantId: SYSTEM_TENANT_ID, name: null, enabled: true, isDefault: true, ...over });
const CONNECTIONS = [
  conn({ id: 'c-lab', slug: 'lab', provider: 'openai-compatible', providerType: 'lm-studio', baseUrl: 'http://lab.lmstudio.internal/v1' }),
  conn({ id: 'c-gpu2', slug: 'gpu-2', name: 'GPU-2', provider: 'openai-compatible', providerType: 'ollama', baseUrl: 'http://gpu-2.ollama.internal/v1' }),
  conn({ id: 'c-openai', slug: 'openai', provider: 'openai', providerType: null, baseUrl: null }),
  conn({ id: 'c-off', slug: 'old-ollama', provider: 'openai-compatible', providerType: 'ollama', baseUrl: 'http://old/v1', enabled: false }),
];

/** TASK-1178 w3 — attempts per connection over the last 5 minutes (the ledger): 190 on the LM Studio lab connection = 38 req/min. */
const ledgerRow = (over: Record<string, unknown>) => ({ provider: 'openai-compatible', service: 'llm', attempts: 0, errors: 0, p95LatencyMs: null, ...over });
const LEDGER = [ledgerRow({ connectionId: 'c-lab', attempts: 190 }), ledgerRow({ connectionId: 'c-openai', provider: 'openai', attempts: 900 })];

/** The guardrail's SYSTEM task elections: the validate screen runs on the Ollama connection; PII in-process. */
type Resolved = { policy: { providerConnectionId?: string | null } | null; model: { provider: string; sourceConnectionId?: string | null } | null };
const GUARDRAIL_DEFAULTS: Record<string, Resolved> = {
  'guardrail.validate': { policy: { providerConnectionId: null }, model: { provider: 'openai-compatible', sourceConnectionId: 'c-gpu2' } },
  'guardrail.pii': { policy: { providerConnectionId: null }, model: { provider: 'built-in', sourceConnectionId: null } },
};

const ASR_VIEW: VllmAutoscaleView = {
  pool: 'asr',
  policy: { mode: 'autoscale', minReplicas: 1, maxReplicas: 3, signal: 'final_text_p95', target: 1, scaleUpAfterSeconds: 300, scaleDownAfterSeconds: 900 },
  enforced: false,
  scalerInstalled: false,
  signal: { name: 'final_text_p95', value: 1.44, unit: 's', aboveTargetSeconds: 720 },
  recommendation: row('vllm:asr').scaling.recommendation!,
};

function build(
  opts: {
    autoscale?: { listViews: () => Promise<VllmAutoscaleView[]> } | null;
    vllmView?: () => Promise<unknown>;
    user?: { roles: string[] };
    tenantId?: string;
    snapshot?: unknown;
    connections?: () => Promise<unknown>;
    guardrailDefaults?: Record<string, Resolved>;
    resolveDefault?: (tenantId: string, taskKey: string, options?: unknown) => Promise<unknown>;
    ledger?: () => Promise<unknown>;
    prom?: Record<string, ReturnType<typeof s>[]>;
  } = {},
) {
  const vllm = { getView: vi.fn(opts.vllmView ?? (async () => VLLM_VIEW)) };
  const fleet = { readPlacement: vi.fn(async () => PLACEMENT) };
  const residency = { getView: vi.fn(async () => RESIDENCY_VIEW) };
  const hopeServices = { get: vi.fn(async () => HOPE) };
  const readiness = { getSnapshot: vi.fn(async () => (opts.snapshot === undefined ? SNAPSHOT : opts.snapshot)) };
  const prom = { ...PROM, ...opts.prom };
  const prometheus = { instantVector: vi.fn(async (q: string) => prom[q] ?? []) };
  const attempts = { aggregateByConnection: vi.fn(opts.ledger ?? (async () => LEDGER)) };
  const effective = { resolveEffective: vi.fn(async (key: string) => ({ key, value: {}, sourceScope: 'system' })) };
  const autoscale = opts.autoscale === undefined ? { listViews: vi.fn(async () => [ASR_VIEW]) } : opts.autoscale;
  const connections = { list: vi.fn(opts.connections ?? (async () => CONNECTIONS)) };
  const defaults = opts.guardrailDefaults ?? GUARDRAIL_DEFAULTS;
  const routing = {
    resolveDefault: vi.fn(
      opts.resolveDefault ??
        (async (_tenantId: string, taskKey: string) => ({ source: defaults[taskKey] ? 'system' : null, ...(defaults[taskKey] ?? { policy: null, model: null }) })),
    ),
  };
  const user = opts.user ?? { roles: ['SUPER_ADMIN'] };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'admin', ...user } : key === 'tenantId' ? opts.tenantId : undefined)) };
  const service = new ModelResidencyServicesOverviewService(
    vllm as never,
    fleet as never,
    residency as never,
    hopeServices as never,
    readiness as never,
    prometheus as never,
    effective as never,
    { emit: vi.fn() } as never,
    cls as never,
    (autoscale ?? undefined) as never,
    connections as never,
    routing as never,
    attempts as never,
  );
  return { service, vllm, autoscale, connections, routing, attempts };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => vi.useRealTimers());

describe('ModelResidencyServicesOverviewService — C-2 rows (AC-3)', () => {
  it('lists one row per built-in service, model servers first, in the fixture order', async () => {
    const { service } = build();
    const out = await service.getOverview();
    expect(out.observedAt).toBe(NOW);
    expect(out.data.map((r) => r.key)).toEqual(ROWS.map((r) => r.key));
    expect(out.data.map((r) => r.kind)).toEqual(ROWS.map((r) => r.kind));
  });

  it('every row carries exactly the fixture keys', async () => {
    const { service } = build();
    const out = await service.getOverview();
    const keys = (o: object) => Object.keys(o).sort();
    for (const r of out.data) {
      expect(keys(r)).toEqual(keys(ROWS[0]));
      expect(keys(r.resources)).toEqual(keys(ROWS[0].resources));
      expect(keys(r.scaling)).toEqual(keys(ROWS[0].scaling));
      expect(keys(r.controls)).toEqual(keys(ROWS[0].controls));
    }
  });

  it.each(['vllm:asr', 'vllm:chat', 'lmstudio:lab', 'tts', 'stt', 'stt-worker', 'nlp', 'guardrail', 'text', 'harness'])('%s matches the fixture row', async (key) => {
    const { service } = build();
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === key)).toEqual(row(key));
  });

  it('vllm:asr — replicas from heartbeats vs placement, reservations from the pool budget, load summed over per-card instances', async () => {
    const { service } = build();
    const out = await service.getOverview();
    // No measured per-pool req/s limit exists (C-2 amendment), so `limit` is null.
    expect(out.data.find((r) => r.key === 'vllm:asr')!.load).toEqual({ value: 10.6, unit: 'req/s', limit: null });
  });

  it('a degraded model server: the engine probe failed → unreachable', async () => {
    const { service } = build();
    const ollama = (await service.getOverview()).data.find((r) => r.key === 'ollama:gpu-2')!;
    expect(ollama.health).toBe('unreachable');
    expect(ollama.models).toEqual([{ modelKey: 'llama-guard-4', state: 'unknown' }]);
    expect(ollama.controls).toEqual(row('ollama:gpu-2').controls);
  });

  it('a residency agent report older than the freshness threshold → stale', async () => {
    const { service } = build();
    const nlp = (await service.getOverview()).data.find((r) => r.key === 'nlp')!;
    expect(nlp.health).toBe('stale');
  });

  it('guardrail: health from hope-services, models with their readiness', async () => {
    const { service } = build();
    const guardrail = (await service.getOverview()).data.find((r) => r.key === 'guardrail')!;
    expect(guardrail).toMatchObject({ health: 'healthy', replicas: { ready: 2, desired: 2 }, models: row('guardrail').models, load: row('guardrail').load });
  });
});

describe('ModelResidencyServicesOverviewService — F-2 concurrency (C-2 amendment)', () => {
  it('vllm:asr — inflight and limit summed over the pool per-card instances', async () => {
    const { service } = build();
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'vllm:asr')!.concurrency).toEqual({ inflight: 7, limit: 8 });
  });

  it('a pool with no live series → null; every non-vLLM row → null', async () => {
    const { service } = build();
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'vllm:chat')!.concurrency).toBeNull();
    for (const r of out.data.filter((x) => !x.key.startsWith('vllm:'))) expect(r.concurrency).toBeNull();
  });

  it('a scraped pool with no engine loaded yet (no in-flight gauges) → 0 in flight, limit 0', async () => {
    const { service } = build({ prom: { [SERVICES_OVERVIEW_PROMQL.vllmScraped]: [s({ service: 'hope-vllm-chat-gpu0' }, 1)] } });
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'vllm:chat')!.concurrency).toEqual({ inflight: 0, limit: 0 });
  });

  it('queries both gauges', async () => {
    expect(SERVICES_OVERVIEW_PROMQL.vllmInflight).toContain('hope_vllm_inflight{');
    expect(SERVICES_OVERVIEW_PROMQL.vllmInflightLimit).toContain('hope_vllm_inflight_limit{');
  });
});

describe('ModelResidencyServicesOverviewService — F-2 guardrail uses', () => {
  it('reads the guardrail SYSTEM elections only, and maps an Ollama-served model to its connection row', async () => {
    const { service, routing } = build();
    const guardrail = (await service.getOverview()).data.find((r) => r.key === 'guardrail')!;
    expect(guardrail.uses).toEqual(['ollama:gpu-2']);
    expect(routing.resolveDefault).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'guardrail.validate', { systemOnly: true });
    for (const call of routing.resolveDefault.mock.calls) {
      expect(call[0]).toBe(SYSTEM_TENANT_ID);
      expect(String(call[1])).toMatch(/^guardrail\./);
    }
  });

  it('the policy-named connection wins; a legacy engine provider with no connection id maps to that engine row', async () => {
    const legacy = conn({ id: 'c-ollama', slug: 'ollama', provider: 'ollama', providerType: null, baseUrl: 'http://ollama.internal:11434' });
    const { service } = build({
      connections: async () => [...CONNECTIONS, legacy],
      guardrailDefaults: {
        'guardrail.safety': { policy: { providerConnectionId: 'c-lab' }, model: { provider: 'openai-compatible', sourceConnectionId: 'c-gpu2' } },
        'guardrail.injection': { policy: { providerConnectionId: null }, model: { provider: 'ollama', sourceConnectionId: null } },
      },
    });
    const guardrail = (await service.getOverview()).data.find((r) => r.key === 'guardrail')!;
    expect(guardrail.uses).toEqual(['lmstudio:lab', 'ollama:ollama']);
  });

  it('a failing election read leaves uses empty and never fails the route', async () => {
    const { service } = build({ resolveDefault: async () => Promise.reject(new Error('db down')) });
    const guardrail = (await service.getOverview()).data.find((r) => r.key === 'guardrail')!;
    expect(guardrail.uses).toEqual([]);
  });
});

describe('ModelResidencyServicesOverviewService — F-3 LM Studio / Ollama rows from SYSTEM connections', () => {
  it('reads the SYSTEM llm connections, never a tenant', async () => {
    const { service, connections } = build();
    await service.getOverview();
    expect(connections.list).toHaveBeenCalledWith('llm', SYSTEM_TENANT_ID);
    for (const call of connections.list.mock.calls) expect(call[1]).toBe(SYSTEM_TENANT_ID);
  });

  it('one row per enabled LM Studio / Ollama connection, keyed by the connection slug; cloud and disabled rows are not servers', async () => {
    const { service } = build();
    const keys = (await service.getOverview()).data.map((r) => r.key).filter((k) => k.startsWith('lmstudio:') || k.startsWith('ollama:'));
    expect(keys).toEqual(['lmstudio:lab', 'ollama:gpu-2']);
  });

  it('rows exist with a cold readiness snapshot: health unknown, no report, no replicas for Ollama', async () => {
    const { service } = build({ snapshot: null });
    const out = await service.getOverview();
    const lab = out.data.find((r) => r.key === 'lmstudio:lab')!;
    const ollama = out.data.find((r) => r.key === 'ollama:gpu-2')!;
    expect(lab).toMatchObject({ name: 'LM Studio (lab)', health: 'unknown', lastReportAt: null });
    expect(ollama).toMatchObject({ name: 'Ollama (GPU-2)', health: 'unknown', lastReportAt: null, replicas: null, models: [] });
  });

  it('the legacy engine row (slug = provider) takes the snapshot engine of its provider; the lmstudio alias is folded', async () => {
    const legacy = conn({ id: 'c-lms', slug: 'lm-studio', provider: 'lm-studio', providerType: null, baseUrl: 'http://elsewhere:1234' });
    const alias = conn({ id: 'c-lms-alias', slug: 'lmstudio', provider: 'lmstudio', providerType: null, baseUrl: 'http://elsewhere:1234' });
    const { service } = build({ connections: async () => [legacy, alias] });
    const out = await service.getOverview();
    const rows = out.data.filter((r) => r.key.startsWith('lmstudio:'));
    expect(rows.map((r) => r.key)).toEqual(['lmstudio:lm-studio']);
    expect(rows[0].health).toBe('healthy');
  });

  it('the connection read failing degrades to the snapshot engines under their provider slug', async () => {
    const { service } = build({ connections: async () => Promise.reject(new Error('db down')) });
    const out = await service.getOverview();
    expect(out.data.map((r) => r.key).filter((k) => k.startsWith('lmstudio:') || k.startsWith('ollama:'))).toEqual(['lmstudio:lm-studio', 'ollama:ollama']);
  });
});

describe('ModelResidencyServicesOverviewService — LM Studio / Ollama load from the inference ledger (TASK-1178 w3)', () => {
  it('reads the last five minutes, platform-wide (no tenant), and turns attempts into requests per minute', async () => {
    const { service, attempts } = build();
    const out = await service.getOverview();
    const [window] = attempts.aggregateByConnection.mock.calls[0] as unknown as [{ from: Date; to: Date; tenantId?: string }];
    expect(window.to.getTime() - window.from.getTime()).toBe(5 * 60_000);
    expect(window.tenantId).toBeUndefined();
    expect(out.data.find((r) => r.key === 'lmstudio:lab')!.load).toEqual({ value: 38, unit: 'req/min', limit: null });
    // No attempt on the Ollama connection: a measured 0, not unknown.
    expect(out.data.find((r) => r.key === 'ollama:gpu-2')!.load).toEqual({ value: 0, unit: 'req/min', limit: null });
  });

  it('the legacy engine row also counts engine calls that named no connection, by provider', async () => {
    const legacy = conn({ id: 'c-ollama', slug: 'ollama', provider: 'ollama', providerType: null, baseUrl: 'http://ollama.internal:11434' });
    const { service } = build({
      connections: async () => [legacy],
      ledger: async () => [ledgerRow({ connectionId: null, provider: 'ollama', attempts: 30 }), ledgerRow({ connectionId: 'c-ollama', provider: 'ollama', attempts: 20 })],
    });
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'ollama:ollama')!.load).toEqual({ value: 10, unit: 'req/min', limit: null });
  });

  it('a failing ledger read leaves engine load unknown and never fails the route', async () => {
    const { service } = build({ ledger: async () => Promise.reject(new Error('db down')) });
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'lmstudio:lab')!.load).toBeNull();
    expect(out.data.find((r) => r.key === 'tts')!.load).toEqual(row('tts').load);
  });
});

describe('ModelResidencyServicesOverviewService — C-4 recommendation embedding', () => {
  it('embeds the autoscale recommendation for a vLLM pool with a saved policy, null for the rest', async () => {
    const { service } = build();
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'vllm:asr')!.scaling).toEqual(row('vllm:asr').scaling);
    for (const r of out.data.filter((x) => x.key !== 'vllm:asr')) expect(r.scaling).toEqual({ mode: 'manual', enforced: false, recommendation: null });
  });

  it('the autoscale token failing → recommendation null, the read still answers', async () => {
    const { service } = build({ autoscale: { listViews: vi.fn(async () => Promise.reject(new Error('boom'))) } });
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'vllm:asr')!.scaling).toEqual({ mode: 'manual', enforced: false, recommendation: null });
  });

  it('no autoscale provider wired → recommendation null', async () => {
    const { service } = build({ autoscale: null });
    const out = await service.getOverview();
    expect(out.data.find((r) => r.key === 'vllm:asr')!.scaling.recommendation).toBeNull();
  });
});

describe('ModelResidencyServicesOverviewService — degradation and gate', () => {
  it('the vLLM view failing keeps the placed pools with unknown health, never fails the read', async () => {
    const { service } = build({ vllmView: async () => Promise.reject(new Error('redis down')) });
    const out = await service.getOverview();
    const asr = out.data.find((r) => r.key === 'vllm:asr')!;
    expect(asr).toMatchObject({ health: 'unknown', replicas: null, models: [] });
    expect(out.data.map((r) => r.key)).toContain('stt');
  });

  it('refuses a tenant admin', async () => {
    const { service } = build({ user: { roles: ['TENANT_ADMIN'] } });
    await expect(service.getOverview()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a super admin with a working tenant selected', async () => {
    const { service } = build({ tenantId: '50000000-0000-0000-0000-000000000000' });
    await expect(service.getOverview()).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('SERVICES_OVERVIEW_PROMQL.reqPerMin — what the HTTP services actually export (dev Prometheus, 2026-11-12)', () => {
  it('counts http_requests_total per job, leaving out health, metrics and internal probes', () => {
    const q = SERVICES_OVERVIEW_PROMQL.reqPerMin;
    expect(q).toContain('http_requests_total');
    expect(q).toContain('sum by (job)');
    for (const probe of ['health', 'metrics', 'internal', 'probe', 'policy-version']) expect(q).toContain(probe);
    expect(q).toMatch(/handler!~/);
    expect(q).toContain('job=~"text|tts|nlp|guardrail|harness"');
    expect(q).toMatch(/ or sum by \(job\) .* \* 0$/);
  });
});
