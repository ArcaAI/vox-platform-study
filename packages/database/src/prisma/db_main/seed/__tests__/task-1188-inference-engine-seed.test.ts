/**
 * TASK-1188 P2-OD-2 — the SYSTEM engine registry at seed.
 *
 * Engines are registered ONLY for deployed built-ins that already have a SYSTEM self-hosted
 * connection to own: LM Studio (`llm/lm-studio`), the vLLM ASR pool (`stt/vllm`), and the two
 * in-process TTS engines (`tts/kokoro`, `tts/indic_parler`). `acceptedFormats` is what each engine
 * actually loads. The phase is CREATE-ONLY and idempotent, and never takes a connection that is
 * missing or already owned.
 *
 * TASK-1188 P3-OD-4/5 (lane 3g) — apps/stt and apps/nlp became engines too (`hope-stt` on
 * `stt/hope-stt`, `hope-nlp` on `nlp/hope-nlp`); guardrail and text load no weights and stay
 * services. `linkBuiltInModelsToEngines` declares every SYSTEM `built-in` stt / tts / nlp model on its
 * engine's connection, so the engine gate covers it.
 *
 * Hermetic: pure data and an in-memory client, like the sibling seed tests.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '../00-constants';
import { SYSTEM_AI_PROVIDER_CONNECTIONS } from '../17-ai-provider-connection';
import {
  HOPE_NLP_CONNECTION_ID,
  HOPE_STT_CONNECTION_ID,
  SYSTEM_INFERENCE_ENGINES,
  builtInEngineConnectionIdFor,
  linkBuiltInModelsToEngines,
  seedInferenceEngines,
} from '../17a-inference-engine';
import { DEFAULT_AI_MODELS } from '../06-ai-models';

const connectionById = new Map(SYSTEM_AI_PROVIDER_CONNECTIONS.map((c) => [c.id, c]));

function memoryClient(opts: { connectionIds?: string[]; engines?: any[] } = {}) {
  const engines: any[] = [...(opts.engines ?? [])];
  const connectionIds = new Set(opts.connectionIds ?? SYSTEM_INFERENCE_ENGINES.map((e) => e.connectionId));
  return {
    engines,
    client: {
      aiProviderConnection: {
        findFirst: vi.fn(async ({ where }: any) => (connectionIds.has(where.id) ? { id: where.id, tenantId: SYSTEM_TENANT_ID } : null)),
      },
      inferenceEngine: {
        findFirst: vi.fn(
          async ({ where }: any) =>
            engines.find((e) => (where.slug ? e.slug === where.slug && e.tenantId === where.tenantId : e.connectionId === where.connectionId)) ??
            null,
        ),
        create: vi.fn(async ({ data }: any) => {
          engines.push(data);
          return data;
        }),
      },
    } as any,
  };
}

describe('SYSTEM_INFERENCE_ENGINES (P2-OD-2)', () => {
  it('registers exactly the deployed built-ins with a SYSTEM self-hosted connection', () => {
    expect(
      SYSTEM_INFERENCE_ENGINES.map((e) => [e.slug, connectionById.get(e.connectionId)?.service, connectionById.get(e.connectionId)?.provider]),
    ).toEqual([
      ['lm-studio', 'llm', 'lm-studio'],
      ['vllm-asr', 'stt', 'vllm'],
      ['tts-kokoro', 'tts', 'kokoro'],
      ['tts-indic-parler', 'tts', 'indic_parler'],
      // TASK-1188 P3-OD-4/5 — the in-process services that load weights.
      ['hope-stt', 'stt', 'hope-stt'],
      ['hope-nlp', 'nlp', 'hope-nlp'],
    ]);
  });

  it('every owned connection is a seeded SYSTEM row, owned once', () => {
    for (const e of SYSTEM_INFERENCE_ENGINES) expect(connectionById.get(e.connectionId)?.tenantId).toBe(SYSTEM_TENANT_ID);
    expect(new Set(SYSTEM_INFERENCE_ENGINES.map((e) => e.connectionId)).size).toBe(SYSTEM_INFERENCE_ENGINES.length);
    expect(new Set(SYSTEM_INFERENCE_ENGINES.map((e) => e.id)).size).toBe(SYSTEM_INFERENCE_ENGINES.length);
  });

  it('acceptedFormats are what each engine loads', () => {
    const formats = Object.fromEntries(SYSTEM_INFERENCE_ENGINES.map((e) => [e.slug, e.acceptedFormats]));
    expect(formats).toEqual({
      'lm-studio': ['GGUF', 'MLX'],
      'vllm-asr': ['SAFETENSOR'],
      'tts-kokoro': ['PYTORCH'],
      'tts-indic-parler': ['SAFETENSOR'],
      'hope-stt': ['FASTER_WHISPER', 'WHISPER_CPP', 'SAFETENSOR', 'ONNX', 'PYTORCH'],
      'hope-nlp': ['SAFETENSOR', 'GGUF'],
    });
  });

  it('registers no engine for guardrail or text (P3-OD-5: they load no weights), and does not retire-and-re-register the generic hope-vllm (P1-OD-1)', () => {
    const owned = SYSTEM_INFERENCE_ENGINES.map((e) => connectionById.get(e.connectionId)!);
    // P3-OD-5 reversed the nlp half of the P2 assertion: apps/nlp IS an engine now.
    expect(owned.some((c) => ['guardrail', 'text'].includes(c.service))).toBe(false);
    expect(SYSTEM_INFERENCE_ENGINES.filter((e) => e.engineType === 'nlp').map((e) => e.slug)).toEqual(['hope-nlp']);
    expect(owned.some((c) => c.service === 'llm' && c.provider === 'vllm')).toBe(false);
    expect(SYSTEM_INFERENCE_ENGINES.every((e) => e.mode === 'placed' && e.servedTasks.length === 1)).toBe(true);
  });

  it('a health probe is a path and an expected status, never a host or a credential', () => {
    for (const e of SYSTEM_INFERENCE_ENGINES) {
      if (e.healthProbe === null) continue;
      expect(Object.keys(e.healthProbe).sort()).toEqual(['expectStatus', 'path']);
      expect(e.healthProbe.path.startsWith('/')).toBe(true);
    }
  });
});

describe('seedInferenceEngines', () => {
  it('creates every engine as a SYSTEM row, REGISTERED', async () => {
    const { client, engines } = memoryClient();
    await expect(seedInferenceEngines(client)).resolves.toMatchObject({ created: 6, skipped: 0 });
    expect(engines.every((e) => e.tenantId === SYSTEM_TENANT_ID && e.status === 'REGISTERED')).toBe(true);
  });

  it('is idempotent: a second run creates nothing', async () => {
    const { client } = memoryClient();
    await seedInferenceEngines(client);
    await expect(seedInferenceEngines(client)).resolves.toMatchObject({ created: 0, skipped: 6 });
    expect(client.inferenceEngine.create).toHaveBeenCalledTimes(6);
  });

  it('skips an engine whose connection is missing, and one whose connection another engine already owns', async () => {
    const [lm, vllm] = SYSTEM_INFERENCE_ENGINES;
    const { client, engines } = memoryClient({
      connectionIds: SYSTEM_INFERENCE_ENGINES.filter((e) => e.slug !== lm!.slug).map((e) => e.connectionId),
      engines: [{ id: 'admin-made', tenantId: SYSTEM_TENANT_ID, slug: 'asr-pool-renamed', connectionId: vllm!.connectionId }],
    });
    await expect(seedInferenceEngines(client)).resolves.toMatchObject({ created: 4, skipped: 2 });
    expect(engines.map((e) => e.slug).sort()).toEqual(['asr-pool-renamed', 'hope-nlp', 'hope-stt', 'tts-indic-parler', 'tts-kokoro']);
  });
});

describe('builtInEngineConnectionIdFor (P3-OD-4/5)', () => {
  const linkOf = new Map(DEFAULT_AI_MODELS.map((m) => [m.slug, builtInEngineConnectionIdFor(m)]));
  const ownedConnections = new Set(SYSTEM_INFERENCE_ENGINES.map((e) => e.connectionId));

  it('links EVERY SYSTEM built-in model of apps/stt, apps/tts and apps/nlp, each to a connection an engine owns', () => {
    const builtIns = DEFAULT_AI_MODELS.filter((m) => m.provider === 'built-in' && ['stt', 'tts', 'nlp'].includes(m.servedBy));
    expect(builtIns.length).toBe(24);
    for (const m of builtIns) {
      const link = linkOf.get(m.slug);
      expect(link, m.slug).not.toBeNull();
      expect(ownedConnections.has(link!), `${m.slug} -> ${link}`).toBe(true);
    }
  });

  it('routes each service to its own engine, and each TTS voice to the engine that loads it', () => {
    expect(linkOf.get('faster-whisper-large-v3-turbo-int8')).toBe(HOPE_STT_CONNECTION_ID);
    expect(linkOf.get('cadence-fast')).toBe(HOPE_STT_CONNECTION_ID);
    expect(linkOf.get('medical-ner')).toBe(HOPE_NLP_CONNECTION_ID);
    expect(linkOf.get('minicheck-flan-t5-large')).toBe(HOPE_NLP_CONNECTION_ID);
    expect(connectionById.get(linkOf.get('kokoro')!)?.provider).toBe('kokoro');
    expect(connectionById.get(linkOf.get('indic-parler-tts')!)?.provider).toBe('indic_parler');
  });

  it('links nothing else: cloud rows, engine-served rows (lm-studio, vllm) and any tenant row keep no seeded link', () => {
    for (const slug of [
      'azure-speech-stt',
      'sarvam-bulbul',
      'azure-neural-voices',
      'arcaai-whisper-large-ml-en-vllm',
      'qwen3guard-gen-0.6b',
      'lms-gemma-4-e4b',
    ]) {
      expect(linkOf.get(slug), slug).toBeNull();
    }
    expect(builtInEngineConnectionIdFor({ tenantId: 'tenant-a', provider: 'built-in', servedBy: 'stt' })).toBeNull();
    expect(
      builtInEngineConnectionIdFor({ tenantId: SYSTEM_TENANT_ID, provider: 'built-in', servedBy: 'tts', metaData: { ttsProvider: 'indic_f5' } }),
    ).toBeNull();
  });

  it('every model format is one its engine accepts', () => {
    const engineOf = new Map(SYSTEM_INFERENCE_ENGINES.map((e) => [e.connectionId, e]));
    for (const m of DEFAULT_AI_MODELS) {
      const link = linkOf.get(m.slug);
      if (!link) continue;
      expect(engineOf.get(link)!.acceptedFormats as readonly string[], `${m.slug} (${m.format})`).toContain(m.format);
    }
  });
});

describe('linkBuiltInModelsToEngines', () => {
  function linkClient(opts: { engines?: Array<{ connectionId: string; status: string }>; rows?: Record<string, string | null> } = {}) {
    const engines = opts.engines ?? SYSTEM_INFERENCE_ENGINES.map((e) => ({ connectionId: e.connectionId, status: 'REGISTERED' }));
    const rows = new Map(
      DEFAULT_AI_MODELS.map((m, i) => [m.slug, { id: `row-${i}`, slug: m.slug, sourceConnectionId: opts.rows?.[m.slug] ?? (null as string | null) }]),
    );
    const update = vi.fn(async ({ where, data }: any) => {
      const row = [...rows.values()].find((r) => r.id === where.id)!;
      row.sourceConnectionId = data.sourceConnectionId;
      return row;
    });
    return {
      rows,
      update,
      client: {
        aiModel: { findFirst: vi.fn(async ({ where }: any) => rows.get(where.slug) ?? null), update },
        inferenceEngine: { findFirst: vi.fn(async ({ where }: any) => engines.find((e) => e.connectionId === where.connectionId) ?? null) },
      } as any,
    };
  }

  it('links every built-in stt / tts / nlp row on a fresh catalogue, then is idempotent', async () => {
    const { client, rows, update } = linkClient();
    await expect(linkBuiltInModelsToEngines(client, DEFAULT_AI_MODELS)).resolves.toMatchObject({ linked: 24, unchanged: 0, skipped: 0 });
    expect(rows.get('silero-vad')!.sourceConnectionId).toBe(HOPE_STT_CONNECTION_ID);
    expect(rows.get('gliner2-guardrails-pii-multi')!.sourceConnectionId).toBe(HOPE_NLP_CONNECTION_ID);
    expect(rows.get('azure-speech-stt')!.sourceConnectionId).toBeNull();
    await expect(linkBuiltInModelsToEngines(client, DEFAULT_AI_MODELS)).resolves.toMatchObject({ linked: 0, unchanged: 24, skipped: 0 });
    expect(update).toHaveBeenCalledTimes(24);
  });

  it('never moves a row an admin declared on another connection', async () => {
    const { client, rows } = linkClient({ rows: { kokoro: 'admin-chosen' } });
    await expect(linkBuiltInModelsToEngines(client, DEFAULT_AI_MODELS)).resolves.toMatchObject({ linked: 23, skipped: 1 });
    expect(rows.get('kokoro')!.sourceConnectionId).toBe('admin-chosen');
  });

  it('does not link to a connection whose engine is missing or RETIRED (that would refuse the model)', async () => {
    const { client, rows } = linkClient({
      engines: SYSTEM_INFERENCE_ENGINES.filter((e) => e.slug !== 'hope-nlp').map((e) => ({
        connectionId: e.connectionId,
        status: e.slug === 'hope-stt' ? 'RETIRED' : 'REGISTERED',
      })),
    });
    await expect(linkBuiltInModelsToEngines(client, DEFAULT_AI_MODELS)).resolves.toMatchObject({ linked: 2, skipped: 22 });
    expect(rows.get('medical-ner')!.sourceConnectionId).toBeNull();
    expect(rows.get('silero-vad')!.sourceConnectionId).toBeNull();
    expect(rows.get('kokoro')!.sourceConnectionId).not.toBeNull();
  });
});
