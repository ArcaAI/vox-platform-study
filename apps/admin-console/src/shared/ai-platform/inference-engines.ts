'use client';

/**
 * TASK-1188 Phase 2 lane 2c (OD-7) — the registered inference engines, as the platform admin's
 * surfaces read them. `GET admin/inference-engines` is super-admin only (404 to anyone else), so
 * only platform-tier components call `useInferenceEngines`.
 *
 * The console shows engines that are REGISTERED and nothing else: a self-hosted choice with no
 * registered engine behind it is not offered. Cloud vendors are providers, not engines, and stay
 * on their own list.
 */
import type { ProviderTypeId } from '@arcaai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GatewayError, getJson, patchWithEtag, postJson } from '@/shared/api';

export type InferenceEngineStatus = 'REGISTERED' | 'HEALTHY' | 'DEGRADED' | 'RETIRED';

/** `InferenceEngineResponse` (`packages/applications/.../inference-engine.dto.ts`). */
export interface InferenceEngine {
  id: string;
  tenantId: string;
  slug: string;
  name: string | null;
  engineType: string;
  servedTasks: string[];
  acceptedFormats: string[];
  mode: string;
  healthProbe: { path: string; expectStatus: number } | null;
  status: InferenceEngineStatus | string;
  statusChangedAt: string | null;
  statusDetail: Record<string, unknown> | null;
  connectionId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const INFERENCE_ENGINES_PATH = 'admin/inference-engines';

export const inferenceEngineKeys = {
  all: ['inference-engines'] as const,
  list: () => [...inferenceEngineKeys.all, 'list'] as const,
};

export function listInferenceEngines(): Promise<InferenceEngine[]> {
  return getJson(INFERENCE_ENGINES_PATH);
}

/** The registered engines (the gateway already omits RETIRED ones). */
export function useInferenceEngines(enabled = true) {
  return useQuery({ queryKey: inferenceEngineKeys.list(), queryFn: listInferenceEngines, enabled });
}

/**
 * The provider type an engine type is presented as. Display metadata (labels, icons) stays keyed by
 * provider type; this map only says which engine type each one stands for. `null` = the engine is
 * not a provider type (stt / tts / nlp / guardrail / text services).
 */
const PROVIDER_TYPE_OF_ENGINE: Readonly<Record<string, ProviderTypeId>> = {
  vllm: 'hope-vllm',
  lmstudio: 'lm-studio',
  ollama: 'ollama',
  'llama-cpp': 'hope-llama-cpp',
  'external-openai-compatible': 'custom',
};

export function providerTypeOfEngine(engineType: string): ProviderTypeId | null {
  return PROVIDER_TYPE_OF_ENGINE[engineType] ?? null;
}

const live = (engine: Pick<InferenceEngine, 'status'>) => engine.status !== 'RETIRED';

/** Self-hosted provider types with at least one registered engine, in registration order. */
export function registeredSelfHostedTypes(engines: readonly InferenceEngine[]): ProviderTypeId[] {
  const types: ProviderTypeId[] = [];
  for (const engine of engines) {
    if (!live(engine)) continue;
    const type = providerTypeOfEngine(engine.engineType);
    if (type && !types.includes(type)) types.push(type);
  }
  return types;
}

/** Is an engine of this `engineType` registered (and not retired)? */
export function engineHasType(engines: readonly InferenceEngine[], engineType: string): boolean {
  return engines.some((engine) => live(engine) && engine.engineType === engineType);
}

// ── Mutations (TASK-1188 F3) ─────────────────────────────────────────────────

/** Vocabulary of `RegisterInferenceEngineRequest` (`packages/applications/.../inference-engine.constants.ts`). */
export const ENGINE_TYPES = ['vllm', 'lmstudio', 'ollama', 'llama-cpp', 'stt', 'tts', 'nlp', 'guardrail', 'text', 'external-openai-compatible'] as const;
export const ENGINE_MODES = ['placed', 'external'] as const;
/** Capabilities an engine's connection can serve (`ENGINE_CONNECTION_SERVICES`). */
export const ENGINE_TASKS = ['llm', 'stt', 'tts'] as const;
export type EngineTask = (typeof ENGINE_TASKS)[number];
/** `AiModelFormat` values. */
export const ENGINE_FORMATS = [
  'SAFETENSOR', 'ONNX', 'NEMO', 'PYTORCH', 'CTRANSLATE2', 'FASTER_WHISPER', 'MLX', 'GGUF', 'ONNX_OPTIMUM', 'AZURE_SPEECH',
  'AZURE_FOUNDRY', 'PARAKEET_CPP', 'CLOUD_API', 'WHISPER_CPP', 'SARVAM', 'OPENAI',
] as const;
export const ENGINE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

export interface RegisterInferenceEngineBody {
  slug: string;
  name?: string;
  engineType: string;
  mode: string;
  servedTasks: string[];
  acceptedFormats: string[];
  /** Create the engine's SYSTEM connection… */
  connection?: { service: EngineTask; baseUrl: string; apiKey?: string };
  /** …or link an existing one. Exactly one of the two. */
  connectionId?: string;
}

export interface UpdateInferenceEngineBody {
  name?: string | null;
  servedTasks?: string[];
  acceptedFormats?: string[];
}

/** The gateway's machine code (`ENGINE_SLUG_TAKEN`, …) from a structured refusal, if the body carried one. */
export function engineErrorCode(error: unknown): string | null {
  if (!(error instanceof GatewayError)) return null;
  const code = (error.details as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : null;
}

export function useRegisterInferenceEngine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: RegisterInferenceEngineBody) => postJson<InferenceEngine>(INFERENCE_ENGINES_PATH, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inferenceEngineKeys.all }),
  });
}

/** PATCH under If-Match: the row version the admin read is the precondition. */
export function useUpdateInferenceEngine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ engine, body }: { engine: Pick<InferenceEngine, 'id' | 'version'>; body: UpdateInferenceEngineBody }) =>
      patchWithEtag<InferenceEngine>(`${INFERENCE_ENGINES_PATH}/${engine.id}`, body, `"${engine.version}"`).then((result) => result.data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inferenceEngineKeys.all }),
  });
}

export function useRetireInferenceEngine() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => postJson<InferenceEngine>(`${INFERENCE_ENGINES_PATH}/${id}/retire`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inferenceEngineKeys.all }),
  });
}
