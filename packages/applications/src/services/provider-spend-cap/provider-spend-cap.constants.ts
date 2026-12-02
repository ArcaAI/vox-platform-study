/**
 * TASK-1188 C-4 — the vocabulary of provider spend caps.
 */
import { AiCapability } from '@arcaai/domains';
import type { ProviderService } from '../ai-provider-connection/constants';

/**
 * The connection services a cap may target, and the ledger capability their spend is metered under.
 * The other `PROVIDER_SERVICES` (rerank, vector, model-registry, deployment) carry no metered spend.
 */
export const SPEND_CAP_SERVICE_CAPABILITY: Readonly<Partial<Record<ProviderService, AiCapability>>> = Object.freeze({
  llm: AiCapability.LLM,
  stt: AiCapability.STT,
  tts: AiCapability.TTS,
  embeddings: AiCapability.EMBEDDING,
});

export const SPEND_CAP_SERVICES = Object.keys(SPEND_CAP_SERVICE_CAPABILITY) as ProviderService[];

export function capabilityOfCapService(service: string): AiCapability | null {
  return SPEND_CAP_SERVICE_CAPABILITY[service as ProviderService] ?? null;
}

/**
 * How long a tenant's computed cap state is reused. Internal plumbing (how often the gate re-reads the
 * ledger), not configuration: a cap reached between two reads is enforced at most this much later on a
 * replica; a cap write on the same replica invalidates at once.
 */
export const SPEND_CAP_CACHE_TTL_MS = 30_000;

/** The in-app notice (`PLATFORM_ALERT` category; see `provider-spend-cap.notifier.ts`). */
export const SPEND_CAP_NOTIFICATION_KIND = 'provider-spend-cap';

/** Stable error codes. */
export const SPEND_CAP_ERROR_CODES = Object.freeze({
  DUPLICATE: 'SPEND_CAP_DUPLICATE',
  INVALID_CONNECTION: 'SPEND_CAP_INVALID_CONNECTION',
  UNKNOWN_PROVIDER: 'SPEND_CAP_UNKNOWN_PROVIDER',
  PLATFORM_ONLY: 'SPEND_CAP_PLATFORM_ADMIN_ONLY',
  SYSTEM_TENANT: 'SPEND_CAP_SYSTEM_TENANT',
});
