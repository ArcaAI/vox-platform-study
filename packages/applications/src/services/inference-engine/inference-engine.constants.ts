import { AiModelFormat, SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { ProviderTypeId } from '@arcaai/types';
import {
  ENGINE_SERVED_PROVIDERS,
  isPlatformInProcessEngineProvider,
  isPlatformSelfHostProvider,
  isTenantSelfHostProvider,
  type ProviderService,
} from '../ai-provider-connection/constants';

/**
 * TASK-1188 C-1 — the engine registry vocabulary. `InferenceEngine.engineType`, `.mode` and
 * `.status` are TEXT columns (a new engine type costs no DDL), so THESE lists are what the API
 * validates against. Never spell them again elsewhere.
 */
export const INFERENCE_ENGINE_TYPES = [
  'vllm',
  'lmstudio',
  'ollama',
  'llama-cpp',
  'stt',
  'tts',
  'nlp',
  'guardrail',
  'text',
  'external-openai-compatible',
] as const;
export type InferenceEngineType = (typeof INFERENCE_ENGINE_TYPES)[number];

/** `placed` = a workload the platform deploys; `external` = an endpoint URL it does not deploy. */
export const INFERENCE_ENGINE_MODES = ['placed', 'external'] as const;
export type InferenceEngineMode = (typeof INFERENCE_ENGINE_MODES)[number];

/** HEALTHY / DEGRADED are written only by the scheduled probe (P2-OD-3); RETIRED is an admin act. */
export const INFERENCE_ENGINE_STATUS = {
  REGISTERED: 'REGISTERED',
  HEALTHY: 'HEALTHY',
  DEGRADED: 'DEGRADED',
  RETIRED: 'RETIRED',
} as const;
export const INFERENCE_ENGINE_STATUSES = Object.values(INFERENCE_ENGINE_STATUS);
export type InferenceEngineStatus = (typeof INFERENCE_ENGINE_STATUS)[keyof typeof INFERENCE_ENGINE_STATUS];

/** The answer `IInferenceEngineRegistry.servingStateFor` gives about one connection (P2-OD-4). */
export const ENGINE_SERVING_STATES = ['SERVING', 'UNHEALTHY', 'NOT_REGISTERED', 'NOT_AN_ENGINE'] as const;
export type EngineServingState = (typeof ENGINE_SERVING_STATES)[number];

export const INFERENCE_ENGINE_ERROR_CODES = {
  NOT_FOUND: 'ENGINE_NOT_FOUND',
  SLUG_INVALID: 'ENGINE_SLUG_INVALID',
  SLUG_TAKEN: 'ENGINE_SLUG_TAKEN',
  CONNECTION_REQUIRED: 'ENGINE_CONNECTION_REQUIRED',
  CONNECTION_NOT_FOUND: 'ENGINE_CONNECTION_NOT_FOUND',
  CONNECTION_NOT_SELF_HOSTED: 'ENGINE_CONNECTION_NOT_SELF_HOSTED',
  CONNECTION_TAKEN: 'ENGINE_CONNECTION_TAKEN',
  CONNECTION_MISMATCH: 'ENGINE_CONNECTION_MISMATCH',
  RETIRED: 'ENGINE_RETIRED',
  NO_CHANGES: 'ENGINE_NO_CHANGES',
  FORMAT_NOT_SERVED_BY_ENGINE: 'FORMAT_NOT_SERVED_BY_ENGINE',
} as const;

/**
 * The capabilities a NEW engine connection may be created on (`register` with `connection`): the
 * self-hosted inference planes a TASK-1166 `openai-compatible` row exists on.
 */
export const ENGINE_CONNECTION_SERVICES: readonly ProviderService[] = Object.freeze(['llm', 'stt', 'tts'] as const);

/**
 * TASK-1188 P3-OD-5 — the planes an engine may OWN a connection on: the three above, plus `nlp`,
 * whose only row is the seeded SYSTEM `nlp:hope-nlp` (`apps/nlp`). An nlp engine links that row; it
 * is never created by a registration, since no `openai-compatible` provider exists on `nlp`.
 */
export const ENGINE_OWNED_CONNECTION_SERVICES: readonly ProviderService[] = Object.freeze([...ENGINE_CONNECTION_SERVICES, 'nlp'] as const);

/**
 * The provider type a NEW engine connection is created with when the request names none. A
 * connection created by an engine registration is a TASK-1166 SYSTEM self-hosted row
 * (`openai-compatible` + `providerType`), and the type picks its adapter.
 */
export const DEFAULT_PROVIDER_TYPE_BY_ENGINE_TYPE: Readonly<Record<InferenceEngineType, ProviderTypeId>> = Object.freeze({
  vllm: 'hope-vllm',
  lmstudio: 'lm-studio',
  ollama: 'ollama',
  'llama-cpp': 'hope-llama-cpp',
  stt: 'custom',
  tts: 'custom',
  nlp: 'custom',
  guardrail: 'custom',
  text: 'custom',
  'external-openai-compatible': 'custom',
});

/**
 * Formats that describe NO artifact. A connection-served row (`register-from-provider`, a BYO
 * declaration) carries `CLOUD_API`: there are no weights for an engine to load, so the B2
 * "format the engine cannot serve" refusal has nothing to judge.
 */
export const NON_ARTIFACT_FORMATS: ReadonlySet<AiModelFormat> = new Set([AiModelFormat.CLOUD_API]);

/**
 * Whether a connection row is a SYSTEM self-hosted inference row, i.e. one an engine may own:
 * the SYSTEM tier, an inference plane (llm / stt / tts / nlp), and a self-hosted provider — a TASK-1166
 * `openai-compatible` row, a platform engine (`lm-studio`, `vllm`, ...), or an in-process engine
 * (`kokoro`, `indic_parler`, and since TASK-1188 P3-OD-4/5 `hope-stt`, `hope-nlp`). Cloud vendors,
 * tenant rows, the `built-in` sentinel and the integration planes (embeddings, model-registry, ...)
 * are not.
 */
export function isSystemSelfHostedInferenceConnection(row: { tenantId: string; service: string; provider: string }): boolean {
  if (row.tenantId !== SYSTEM_TENANT_ID) return false;
  const service = row.service as ProviderService;
  if (!ENGINE_OWNED_CONNECTION_SERVICES.includes(service)) return false;
  return (
    isTenantSelfHostProvider(service, row.provider) ||
    isPlatformSelfHostProvider(service, row.provider) ||
    isPlatformInProcessEngineProvider(service, row.provider) ||
    ENGINE_SERVED_PROVIDERS.has(row.provider)
  );
}
