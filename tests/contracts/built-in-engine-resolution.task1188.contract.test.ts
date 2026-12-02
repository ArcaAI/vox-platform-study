/**
 * TASK-1188 P3-OD-4 / P3-OD-5 (lane 3g) — GOLDEN: linking the built-in stt, tts and nlp models to
 * engine-owned SYSTEM connections changes no resolution.
 *
 * The world is the SEEDED one, read from the seed modules themselves (connections, engines, the
 * model catalogue and whatever model→connection links the seed writes), so the test follows the
 * seed rather than a hand copy. Every built-in stt / tts / nlp model, and the cloud stt / tts rows
 * beside them, is driven through the REAL gate (`TenantModelGate` + `ModelAvailabilityReader` +
 * `EngineServingReader`, repositories in memory) at every chain tier:
 *
 *   selected model (`admitSelectedModel`) · agent fallback (`admitFallbackModel`) ·
 *   tenant task default and platform task default (`resolveTaskDefaultModels`) ·
 *   `platform-task` mode (`platformTaskVerdicts`).
 *
 * The expectation is the same before and after the seed links the models: each tier returns the
 * model it was given. Written first against the base (no links), seen green, kept green.
 *
 * Then the teeth: once linked, an UNHEALTHY engine refuses the models it serves
 * (`ENGINE_UNHEALTHY`), and a tenant's own BYO stt / tts models are untouched by any of it.
 */
import { describe, expect, it } from 'vitest';
import type { Logger } from '@nestjs/common';
import { SYSTEM_AI_PROVIDER_CONNECTIONS } from '../../packages/database/src/prisma/db_main/seed/17-ai-provider-connection';
import * as engineSeed from '../../packages/database/src/prisma/db_main/seed/17a-inference-engine';
import { DEFAULT_AI_MODELS } from '../../packages/database/src/prisma/db_main/seed/06-ai-models';
import { SYSTEM_TENANT_ID } from '../../packages/database/src/prisma/db_main/seed/00-constants';
import {
  EngineServingReader,
  ModelAvailabilityReader,
  TenantModelGate,
  type GateModel,
  type ModelAvailability,
} from '../../packages/applications/src/services/ai-model/model-availability';
import { platformTaskVerdicts } from '../../packages/applications/src/services/ai-model/platform-task-gate';
import { MODEL_TASK_TYPE_SERVICE, type ProviderService } from '../../packages/applications/src/services/ai-provider-connection/constants';
import { admitFallbackModel, admitSelectedModel, resolveTaskDefaultModels } from '../../packages/applications/src/services/agent/inference-chain';
import { toResolvedModel } from '../../packages/applications/src/services/agent/agent-resolver.service';

const TENANT = 'tenant-golden';
const quiet = { warn: () => undefined } as unknown as Pick<Logger, 'warn'>;

type Row = Record<string, unknown>;

/** Prisma-ish `where` over plain rows: equality, `{ in }`, `{ isEmpty }`. */
const matches = (row: Row, filters: Record<string, unknown>): boolean =>
  Object.entries(filters).every(([key, want]) => {
    const value = row[key];
    if (want && typeof want === 'object' && !Array.isArray(want)) {
      if ('in' in want) return ((want as { in: unknown[] }).in ?? []).includes(value);
      if ('isEmpty' in want) return (Array.isArray(value) ? value.length === 0 : true) === (want as { isEmpty: boolean }).isEmpty;
    }
    return value === want;
  });

/** The seed's model→connection link, if this build of the seed writes one (none on the base). */
const seededLinkOf: (model: { slug: string; tenantId: string; provider: string; servedBy: string; metaData?: unknown }) => string | null =
  (engineSeed as unknown as { builtInEngineConnectionIdFor?: typeof seededLinkOf }).builtInEngineConnectionIdFor ?? (() => null);

interface World {
  connections: Row[];
  engines: Array<{ connectionId: string; status: string; slug: string; servedTasks: readonly string[] }>;
  models: Row[];
}

/** The SYSTEM world exactly as the seed leaves a fresh database (plus optional tenant rows). */
function seededWorld(extra: { connections?: Row[]; models?: Row[] } = {}): World {
  const connections: Row[] = SYSTEM_AI_PROVIDER_CONNECTIONS.map((row) => ({
    id: row.id,
    tenantId: row.tenantId,
    service: row.service,
    provider: row.provider,
    slug: row.provider,
    defaultForProvider: row.provider,
    enabled: row.enabled,
    limitedToTenants: [],
    resourceStatus: 'ENABLED',
  }));
  const engines = engineSeed.SYSTEM_INFERENCE_ENGINES.map((engine) => ({
    connectionId: engine.connectionId,
    status: 'REGISTERED',
    slug: engine.slug,
    servedTasks: engine.servedTasks,
  }));
  const models: Row[] = DEFAULT_AI_MODELS.map((model, index) => {
    const { isPlatformDefaultFor: _election, ...row } = model as typeof model & { isPlatformDefaultFor?: unknown };
    return {
      ...row,
      id: (row as Row).id ?? `seed-model-${index}`,
      limitedToPlans: [],
      limitedToTenants: [],
      sourceConnectionId: seededLinkOf(model as never),
    };
  });
  return { connections: [...connections, ...(extra.connections ?? [])], engines, models: [...models, ...(extra.models ?? [])] };
}

function readers(world: World) {
  const connections = {
    findAll: async ({ filters }: { filters: Record<string, unknown> }) => world.connections.filter((row) => matches(row, filters)),
  };
  const engines = {
    findByConnectionIds: async (ids: string[]) => world.engines.filter((engine) => ids.includes(engine.connectionId)),
  };
  const models = { findAll: async ({ filters }: { filters: Record<string, unknown> }) => world.models.filter((row) => matches(row, filters)) };
  const engineReader = new EngineServingReader({ connections: connections as never, engines: engines as never });
  const availability = new ModelAvailabilityReader({
    tenants: { findById: async () => ({ plan: 'ENTERPRISE' }) },
    optOuts: { findAll: async () => [] },
    connections: connections as never,
    models: models as never,
  });
  return { engineReader, availability };
}

async function tenantGate(world: World): Promise<TenantModelGate> {
  const { engineReader, availability } = readers(world);
  return new TenantModelGate(await availability.load(TENANT), availability, engineReader);
}

const serviceOf = (model: Row): ProviderService | null => MODEL_TASK_TYPE_SERVICE[model.taskType as keyof typeof MODEL_TASK_TYPE_SERVICE] ?? null;

const TASK_KEY: Partial<Record<ProviderService, 'stt.transcribe' | 'tts.synthesize'>> = { stt: 'stt.transcribe', tts: 'tts.synthesize' };

/** The SYSTEM stt / tts / nlp catalogue rows — built-in AND cloud — whatever this build seeds. */
const PLANE_MODELS = (world: World): Row[] =>
  world.models.filter((model) => model.tenantId === SYSTEM_TENANT_ID && ['stt', 'tts', 'nlp', 'vllm'].includes(String(model.servedBy)));

/** Every tier a model can be chosen at, and what each returns for it. */
async function resolveAtEveryTier(world: World, model: Row): Promise<Record<string, unknown>> {
  const service = serviceOf(model);
  const gateModel = toResolvedModel(model as never, 'primary') as unknown as GateModel;
  const context = { tenantId: TENANT, agentSlug: 'golden-agent' };
  const out: Record<string, unknown> = {};

  // Catalogue / no-plane read of the gate (an nlp model has no connection service).
  out.gate = await (await tenantGate(world)).check(gateModel, service);
  // `platform-task` mode: engine registration and health only.
  const [platform] = await platformTaskVerdicts({ openPlatformTaskGate: async () => TenantModelGate.forPlatformTask(readers(world).engineReader) }, [
    { ...gateModel, taskType: String(model.taskType) },
  ]);
  out.platformTask = platform;

  if (service) {
    out.selected = await admitSelectedModel(await tenantGate(world), gateModel, service, true, context, quiet);
    out.fallback = await admitFallbackModel(await tenantGate(world), gateModel, service, { ...context, kind: 'fallback-model' }, quiet);
    const taskKey = TASK_KEY[service];
    if (taskKey) {
      const entity = model as never;
      const tenantTier = {
        resolveDefault: async () => ({ source: 'tenant', model: null }),
        resolveOrderedDefaults: async (_t: string, _k: string, { tier }: { tier: string }) =>
          tier === 'tenant' ? { source: 'tenant', models: [entity] } : { source: 'system', models: [] },
      };
      const platformTier = {
        resolveDefault: async () => ({ source: 'system', model: null }),
        resolveOrderedDefaults: async (_t: string, _k: string, { tier }: { tier: string }) =>
          tier === 'tenant' ? { source: 'system', models: [] } : { source: 'system', models: [entity] },
      };
      const pick = async (routing: unknown) =>
        (await resolveTaskDefaultModels(routing as never, TENANT, taskKey, quiet, { gate: await tenantGate(world), service })).map((d) => [
          d.kind,
          d.model.slug,
        ]);
      out.tenantDefault = await pick(tenantTier);
      out.platformDefault = await pick(platformTier);
    }
  }
  return out;
}

/** What the base answered for every model: served at every tier it can be chosen at. */
function servedEverywhere(model: Row): Record<string, unknown> {
  const service = serviceOf(model);
  const available: ModelAvailability = { available: true };
  const out: Record<string, unknown> = { gate: available, platformTask: available };
  if (service) {
    out.selected = true;
    out.fallback = true;
    if (TASK_KEY[service]) {
      out.tenantDefault = [['tenant-default', model.slug]];
      out.platformDefault = [['platform-default', model.slug]];
    }
  }
  return out;
}

describe('TASK-1188 P3-OD-4/5 GOLDEN — built-in stt / tts / nlp resolution is unchanged by the engine links', () => {
  const world = seededWorld();
  const plane = PLANE_MODELS(world);

  it('the golden set covers every built-in stt, tts and nlp model the seed ships', () => {
    const builtIn = plane.filter((m) => m.provider === 'built-in').map((m) => `${m.servedBy}:${m.slug}`);
    // 15 apps/stt, 2 apps/tts and 7 apps/nlp built-ins (a count change here is a catalogue change: update it with the reason).
    expect(builtIn.filter((k) => k.startsWith('stt:'))).toHaveLength(15);
    expect(builtIn.filter((k) => k.startsWith('tts:'))).toHaveLength(2);
    expect(builtIn.filter((k) => k.startsWith('nlp:'))).toHaveLength(7);
  });

  for (const model of plane) {
    it(`${String(model.servedBy)}:${String(model.slug)} (${String(model.provider)}) — the same model at every tier`, async () => {
      expect(await resolveAtEveryTier(world, model)).toEqual(servedEverywhere(model));
    });
  }
});

describe('TASK-1188 P3-OD-4/5 — a tenant BYO stt / tts model is unaffected', () => {
  const byoConnections: Row[] = [
    {
      id: 'c-byo-stt',
      tenantId: TENANT,
      service: 'stt',
      provider: 'openai-compatible',
      slug: 'my-asr',
      defaultForProvider: 'openai-compatible',
      limitedToTenants: [],
    },
    {
      id: 'c-byo-tts',
      tenantId: TENANT,
      service: 'tts',
      provider: 'openai-compatible',
      slug: 'my-tts',
      defaultForProvider: 'openai-compatible',
      limitedToTenants: [],
    },
    {
      id: 'c-byo-azure',
      tenantId: TENANT,
      service: 'stt',
      provider: 'azure-speech',
      slug: 'azure-speech',
      defaultForProvider: 'azure-speech',
      limitedToTenants: [],
    },
  ];
  const byoModels: Row[] = [
    {
      id: 'm-byo-stt',
      slug: 'my-whisper',
      tenantId: TENANT,
      provider: 'openai-compatible',
      taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
      servedBy: 'gateway-proxy',
      sourceConnectionId: 'c-byo-stt',
      format: 'CLOUD_API',
    },
    {
      id: 'm-byo-tts',
      slug: 'my-voice',
      tenantId: TENANT,
      provider: 'openai-compatible',
      taskType: 'TEXT_TO_SPEECH',
      servedBy: 'gateway-proxy',
      sourceConnectionId: 'c-byo-tts',
      format: 'CLOUD_API',
    },
    {
      id: 'm-byo-azure',
      slug: 'my-azure-stt',
      tenantId: TENANT,
      provider: 'azure-speech',
      taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
      servedBy: 'gateway-proxy',
      sourceConnectionId: 'c-byo-azure',
      format: 'AZURE_SPEECH',
    },
  ];

  for (const model of byoModels) {
    it(`${String(model.slug)} is served at every tier, healthy engines or not`, async () => {
      const world = seededWorld({ connections: byoConnections, models: byoModels });
      for (const engine of world.engines) engine.status = 'DEGRADED';
      const out = await resolveAtEveryTier(world, model);
      expect(out.gate).toEqual({ available: true });
      expect(out.selected).toBe(true);
      expect(out.fallback).toBe(true);
      expect(out.tenantDefault).toEqual([['tenant-default', model.slug]]);
    });
  }
});

describe('TASK-1188 P3-OD-4 — an unhealthy stt engine refuses the built-in stt models it serves', () => {
  it('every apps/stt built-in model is ENGINE_UNHEALTHY at every tier while its engine is DEGRADED', async () => {
    const world = seededWorld();
    for (const engine of world.engines) if (engine.servedTasks.includes('stt')) engine.status = 'DEGRADED';
    const sttBuiltIns = PLANE_MODELS(world).filter((m) => m.servedBy === 'stt' && m.provider === 'built-in');
    expect(sttBuiltIns.length).toBeGreaterThan(0);
    for (const model of sttBuiltIns) {
      const out = await resolveAtEveryTier(world, model);
      expect(out.gate, String(model.slug)).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
      expect(out.platformTask, String(model.slug)).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
      // A row with no connection plane (`cadence-fast`, a token classifier apps/stt runs) is never an
      // agent's selected model or a task default; the gate and platform-task readings above cover it.
      if (!serviceOf(model)) continue;
      expect(out.selected, String(model.slug)).toBe(false);
      expect(out.fallback, String(model.slug)).toBe(false);
      expect(out.tenantDefault, String(model.slug)).toEqual([]);
      expect(out.platformDefault, String(model.slug)).toEqual([]);
    }
  });

  it('an unhealthy nlp engine refuses the nlp models in platform-task mode', async () => {
    const world = seededWorld();
    for (const engine of world.engines) if (engine.servedTasks.includes('nlp')) engine.status = 'DEGRADED';
    const nlpBuiltIns = PLANE_MODELS(world).filter((m) => m.servedBy === 'nlp' && m.provider === 'built-in');
    for (const model of nlpBuiltIns) {
      expect((await resolveAtEveryTier(world, model)).platformTask, String(model.slug)).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
    }
  });

  it('an unhealthy tts engine refuses only the voice it serves (kokoro down, indic-parler still serves)', async () => {
    const world = seededWorld();
    for (const engine of world.engines) if (engine.slug === 'tts-kokoro') engine.status = 'DEGRADED';
    const bySlug = new Map(PLANE_MODELS(world).map((m) => [m.slug, m]));
    expect((await resolveAtEveryTier(world, bySlug.get('kokoro')!)).gate).toEqual({ available: false, reason: 'ENGINE_UNHEALTHY' });
    expect((await resolveAtEveryTier(world, bySlug.get('indic-parler-tts')!)).gate).toEqual({ available: true });
  });
});
