/**
 * TASK-1188 P2-OD-2 — the SYSTEM inference-engine registry at seed (C-1).
 *
 * An engine is SYSTEM configuration that OWNS one SYSTEM self-hosted `AiProviderConnection`. The seed
 * registers an engine ONLY for a deployed built-in that already has such a connection (seeded by
 * `17-ai-provider-connection.ts`):
 *
 * | Engine             | Owned connection     | Loads                                                        |
 * |--------------------|----------------------|--------------------------------------------------------------|
 * | `lm-studio`        | `llm/lm-studio`      | GGUF, MLX (LM Studio's two model formats)                    |
 * | `vllm-asr`         | `stt/vllm`           | SAFETENSOR (the fp16 Whisper checkpoint on `hope-vllm-asr`)  |
 * | `tts-kokoro`       | `tts/kokoro`         | PYTORCH (`KModel(config, model)` + voice `.pt`, in apps/tts)  |
 * | `tts-indic-parler` | `tts/indic_parler`   | SAFETENSOR (parler-tts, transformers weights, in apps/tts)    |
 *
 * NOT registered, deliberately:
 *  - `vllm.pools` entries: the pools are `vllm.pools` settings that all sit behind the ONE `stt/vllm`
 *    connection (`hope-vllm-asr`); a pool has no connection row of its own, so there is nothing for
 *    a per-pool engine to own. One engine per pool needs one connection per pool first.
 *  - the generic `llm/vllm` (`hope-vllm`): retired by P1-OD-1.
 *  - `ollama`, `llama-cpp`, `indic_f5`: not deployed (or licence-gated) — they stay unregistered and
 *    so invisible in the console until someone registers one (OD-7).
 *  - guardrail and text: they load no weights, so they stay services, not engines (P3-OD-5).
 *
 * TASK-1188 P3-OD-4/5 added two in-process engines, each owning the keyless SYSTEM row seeded for it:
 *
 * | Engine     | Owned connection | Loads                                                              |
 * |------------|------------------|--------------------------------------------------------------------|
 * | `hope-stt` | `stt/hope-stt`   | every format apps/stt's `built-in` models ship in                  |
 * | `hope-nlp` | `nlp/hope-nlp`   | SAFETENSOR (transformers / GLiNER), GGUF (MiniCheck)               |
 *
 * and {@link linkBuiltInModelsToEngines} declares each SYSTEM `built-in` stt / tts / nlp model on the
 * connection of the engine that loads it (`AiModel.sourceConnectionId`), which is what puts those
 * models behind the engine gate (`ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`). They keep
 * `provider: 'built-in'`, so no credential, fold or routing path changes.
 *
 * CREATE-ONLY and idempotent: a row whose slug exists is kept as is (an admin may have edited it); a
 * connection that is missing, or already owned by another engine, is skipped with a log line.
 *
 * Ids: block `8d000000-…` (registered in `00-constants.ts`).
 */
import type { CorePrismaClient } from '../../../client';
import { AiModelFormat } from './ai-models/shared';
import { SYSTEM_TENANT_ID, SYSTEM_USER_ID } from './00-constants';

export interface InferenceEngineSeed {
  id: string;
  slug: string;
  name: string;
  engineType: string;
  servedTasks: string[];
  acceptedFormats: Array<(typeof AiModelFormat)[keyof typeof AiModelFormat]>;
  mode: 'placed' | 'external';
  healthProbe: { path: string; expectStatus: number } | null;
  /** The seeded SYSTEM connection this engine owns (`17-ai-provider-connection.ts`). */
  connectionId: string;
}

export const SYSTEM_INFERENCE_ENGINES: readonly InferenceEngineSeed[] = Object.freeze([
  {
    id: '8d000000-0000-0000-0000-000000000001',
    slug: 'lm-studio',
    name: 'LM Studio',
    engineType: 'lmstudio',
    servedTasks: ['llm'],
    acceptedFormats: [AiModelFormat.GGUF, AiModelFormat.MLX],
    mode: 'placed',
    healthProbe: { path: '/v1/models', expectStatus: 200 },
    connectionId: '87000000-0000-0000-0000-000000000002',
  },
  {
    id: '8d000000-0000-0000-0000-000000000002',
    slug: 'vllm-asr',
    name: 'vLLM ASR pool',
    engineType: 'vllm',
    servedTasks: ['stt'],
    acceptedFormats: [AiModelFormat.SAFETENSOR],
    mode: 'placed',
    healthProbe: { path: '/health', expectStatus: 200 },
    connectionId: '87000000-0000-0000-0000-0000000000c5',
  },
  {
    // In-process inside apps/tts: no endpoint, so the connection health sweep (which probes rows with a
    // baseUrl only) never probes it and it stays REGISTERED.
    id: '8d000000-0000-0000-0000-000000000003',
    slug: 'tts-kokoro',
    name: 'Kokoro TTS',
    engineType: 'tts',
    servedTasks: ['tts'],
    acceptedFormats: [AiModelFormat.PYTORCH],
    mode: 'placed',
    healthProbe: null,
    connectionId: '87000000-0000-0000-0000-0000000000d3',
  },
  {
    id: '8d000000-0000-0000-0000-000000000004',
    slug: 'tts-indic-parler',
    name: 'Indic Parler TTS',
    engineType: 'tts',
    servedTasks: ['tts'],
    acceptedFormats: [AiModelFormat.SAFETENSOR],
    mode: 'placed',
    healthProbe: null,
    connectionId: '87000000-0000-0000-0000-0000000000d4',
  },
  {
    // TASK-1188 P3-OD-4 — `apps/stt` itself. In-process: its row has no endpoint, so the sweep never
    // probes it and it stays REGISTERED until an admin retires it (or a probe lands for it).
    id: '8d000000-0000-0000-0000-000000000005',
    slug: 'hope-stt',
    name: 'HOPE speech-to-text',
    engineType: 'stt',
    servedTasks: ['stt'],
    acceptedFormats: [AiModelFormat.FASTER_WHISPER, AiModelFormat.WHISPER_CPP, AiModelFormat.SAFETENSOR, AiModelFormat.ONNX, AiModelFormat.PYTORCH],
    mode: 'placed',
    healthProbe: null,
    connectionId: '87000000-0000-0000-0000-0000000000c6',
  },
  {
    // TASK-1188 P3-OD-5 — `apps/nlp` (NER, classifiers, guard models). In-process, like `hope-stt`.
    id: '8d000000-0000-0000-0000-000000000006',
    slug: 'hope-nlp',
    name: 'HOPE NLP',
    engineType: 'nlp',
    servedTasks: ['nlp'],
    acceptedFormats: [AiModelFormat.SAFETENSOR, AiModelFormat.GGUF],
    mode: 'placed',
    healthProbe: null,
    connectionId: '87000000-0000-0000-0000-0000000000b1',
  },
]);

/** The SYSTEM connection `apps/stt`'s in-process models are declared on (`17-ai-provider-connection.ts`). */
export const HOPE_STT_CONNECTION_ID = '87000000-0000-0000-0000-0000000000c6';
/** The SYSTEM connection `apps/nlp`'s in-process models are declared on. */
export const HOPE_NLP_CONNECTION_ID = '87000000-0000-0000-0000-0000000000b1';
/** The in-process TTS engines' connections, by the engine name `apps/tts` knows them by (`metaData.ttsProvider`). */
export const TTS_ENGINE_CONNECTION_IDS: Readonly<Record<string, string>> = Object.freeze({
  kokoro: '87000000-0000-0000-0000-0000000000d3',
  indic_parler: '87000000-0000-0000-0000-0000000000d4',
});

/** The fields of a catalogue row the link decision reads. */
export interface BuiltInModelLinkInput {
  tenantId: string;
  provider: string;
  servedBy: string;
  metaData?: unknown;
}

/**
 * TASK-1188 P3-OD-4/5 — the SYSTEM connection a built-in model is SERVED on, or `null` when the row is
 * not a SYSTEM `built-in` model of `apps/stt`, `apps/tts` or `apps/nlp`. Pure.
 *
 * The serving service is the row's own `servedBy`; a TTS row is matched to its voice engine by
 * `metaData.ttsProvider`, the name `apps/tts` and the TTS resolver already use for it
 * (`ttsEngineProvider`). A TTS row naming an engine with no seeded engine is left unlinked rather
 * than guessed.
 */
export function builtInEngineConnectionIdFor(model: BuiltInModelLinkInput): string | null {
  if (model.tenantId !== SYSTEM_TENANT_ID || model.provider !== 'built-in') return null;
  if (model.servedBy === 'stt') return HOPE_STT_CONNECTION_ID;
  if (model.servedBy === 'nlp') return HOPE_NLP_CONNECTION_ID;
  if (model.servedBy === 'tts') {
    const meta = model.metaData && typeof model.metaData === 'object' ? (model.metaData as Record<string, unknown>) : {};
    const engine = typeof meta.ttsProvider === 'string' ? meta.ttsProvider : null;
    return (engine && TTS_ENGINE_CONNECTION_IDS[engine]) || null;
  }
  return null;
}

type SeedInferenceEngineClient = Pick<CorePrismaClient, 'aiProviderConnection' | 'inferenceEngine'>;

export const seedInferenceEngines = async (client: SeedInferenceEngineClient): Promise<{ success: true; created: number; skipped: number }> => {
  console.log('Seeding SYSTEM InferenceEngine rows ...');
  let created = 0;
  let skipped = 0;
  for (const engine of SYSTEM_INFERENCE_ENGINES) {
    const existing = await client.inferenceEngine.findFirst({ where: { tenantId: SYSTEM_TENANT_ID, slug: engine.slug } });
    if (existing) {
      console.log(`  InferenceEngine "${engine.slug}" exists — KEPT AS IS, not updated from the seed`);
      skipped += 1;
      continue;
    }
    const connection = await client.aiProviderConnection.findFirst({ where: { id: engine.connectionId, tenantId: SYSTEM_TENANT_ID } });
    if (!connection) {
      console.warn(`  ⚠️  InferenceEngine "${engine.slug}" skipped: its SYSTEM connection ${engine.connectionId} does not exist`);
      skipped += 1;
      continue;
    }
    const owner = await client.inferenceEngine.findFirst({ where: { connectionId: engine.connectionId } });
    if (owner) {
      console.warn(`  ⚠️  InferenceEngine "${engine.slug}" skipped: connection ${engine.connectionId} is already owned by "${owner.slug}"`);
      skipped += 1;
      continue;
    }
    await client.inferenceEngine.create({
      data: {
        id: engine.id,
        tenantId: SYSTEM_TENANT_ID,
        slug: engine.slug,
        name: engine.name,
        engineType: engine.engineType,
        servedTasks: [...engine.servedTasks],
        acceptedFormats: [...engine.acceptedFormats],
        mode: engine.mode,
        ...(engine.healthProbe ? { healthProbe: engine.healthProbe } : {}),
        status: 'REGISTERED',
        connectionId: engine.connectionId,
        createdBy: SYSTEM_USER_ID,
      },
    });
    console.log(`  Created InferenceEngine "${engine.slug}" (${engine.engineType}, ${engine.acceptedFormats.join('/')})`);
    created += 1;
  }
  console.log(`Seeded InferenceEngine: ${created} created, ${skipped} skipped`);
  return { success: true, created, skipped };
};

type SeedLinkClient = Pick<CorePrismaClient, 'aiModel' | 'inferenceEngine'>;

/**
 * TASK-1188 P3-OD-4/5 — declare every SYSTEM `built-in` stt / tts / nlp catalogue row on the connection
 * of the engine that loads it ({@link builtInEngineConnectionIdFor}). Runs AFTER the engines are seeded.
 *
 * Idempotent, and it never moves a model off a connection an admin chose:
 *  - a row already on its engine's connection is left alone;
 *  - a row on ANOTHER connection is kept as is (logged);
 *  - a row whose engine is missing or RETIRED is NOT linked (logged): a link to a connection with no
 *    serving engine would refuse the model (`ENGINE_NOT_REGISTERED`), and an unlinked row is exactly
 *    what it was before this phase existed.
 */
export const linkBuiltInModelsToEngines = async (
  client: SeedLinkClient,
  models: readonly (BuiltInModelLinkInput & { slug: string })[],
): Promise<{ success: true; linked: number; unchanged: number; skipped: number }> => {
  console.log('Linking built-in stt / tts / nlp models to their inference engines ...');
  const engineServes = new Map<string, boolean>();
  const serves = async (connectionId: string): Promise<boolean> => {
    if (!engineServes.has(connectionId)) {
      const engine = await client.inferenceEngine.findFirst({ where: { tenantId: SYSTEM_TENANT_ID, connectionId } });
      engineServes.set(connectionId, !!engine && engine.status !== 'RETIRED');
    }
    return engineServes.get(connectionId)!;
  };

  let linked = 0;
  let unchanged = 0;
  let skipped = 0;
  for (const model of models) {
    const connectionId = builtInEngineConnectionIdFor(model);
    if (!connectionId) continue;
    const row = await client.aiModel.findFirst({ where: { tenantId: SYSTEM_TENANT_ID, slug: model.slug } });
    if (!row) {
      skipped += 1;
      continue;
    }
    if (row.sourceConnectionId === connectionId) {
      unchanged += 1;
      continue;
    }
    if (row.sourceConnectionId) {
      console.warn(`  ⚠️  AiModel "${model.slug}" is declared on connection ${row.sourceConnectionId} — KEPT AS IS, not moved to ${connectionId}`);
      skipped += 1;
      continue;
    }
    if (!(await serves(connectionId))) {
      console.warn(`  ⚠️  AiModel "${model.slug}" NOT linked: no live inference engine owns connection ${connectionId}`);
      skipped += 1;
      continue;
    }
    await client.aiModel.update({ where: { id: row.id }, data: { sourceConnectionId: connectionId, version: { increment: 1 } } });
    console.log(`  Linked AiModel "${model.slug}" to engine connection ${connectionId}`);
    linked += 1;
  }
  console.log(`Linked built-in models: ${linked} linked, ${unchanged} already linked, ${skipped} skipped`);
  return { success: true, linked, unchanged, skipped };
};
