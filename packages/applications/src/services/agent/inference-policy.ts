/**
 * TASK-1150 — the retry policy and the attempt attribution every inference caller shares. Pure apart
 * from the settings read, and free of the agent resolver, so `TextRequestEnrichmentService` can use it.
 */
import type { Logger } from '@nestjs/common';
import type { InferenceRetryLane, InferenceRetryPolicy } from '@arcaai/types';
import type { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import {
  INFERENCE_RETRY_LIVE_MAX_RETRIES_KEY,
  INFERENCE_RETRY_LIVE_TOTAL_BUDGET_MS_KEY,
  INFERENCE_RETRY_MAX_RETRIES_KEY,
  INFERENCE_RETRY_TOTAL_BUDGET_MS_KEY,
} from '../settings-registry/descriptors/inference-retry.descriptors';
import {
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_SPEECH_TO_TEXT_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_GENERATION_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_TO_SPEECH_KEY,
} from '../settings-registry/descriptors/platform-defaults.descriptors';

/** Tier 1 is the agent's own choice (primary and its fallback list), 2 the tenant's, 3 the platform's. */
export function candidateTier(kind: string): 1 | 2 | 3 {
  if (kind === 'tenant-default') return 2;
  if (kind === 'platform-default') return 3;
  return 1;
}

/** Which attempt of a chain a usage row belongs to (`USAGE_LEGS`). */
export function usageLegOfCandidate(kind: string): 'primary' | 'fallback' | 'tenant-default' | 'platform-default' {
  if (kind === 'primary') return 'primary';
  if (kind === 'tenant-default' || kind === 'platform-default') return kind;
  return 'fallback';
}

/** The `leg` a served candidate adds to its usage rows: nothing for the primary, as it always was. */
export function usageLegAttribute(kind: string | null | undefined): { leg?: ReturnType<typeof usageLegOfCandidate> } {
  return kind && kind !== 'primary' ? { leg: usageLegOfCandidate(kind) } : {};
}

const storedWholeNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/**
 * The four `inference.retry.*` settings, tenant → SYSTEM → descriptor default. `null` when they
 * cannot be read: the spec then says nothing and each runtime keeps its own behaviour, which is
 * how a gateway and a runtime stay deployable in either order.
 */
export async function readInferenceRetryPolicy(
  settings: Pick<EffectiveSettingsService, 'resolveEffective'> | undefined,
  tenantId: string | null | undefined,
  logger: Pick<Logger, 'warn'>,
): Promise<InferenceRetryPolicy | null> {
  if (!settings) return null;
  try {
    const read = async (key: string) => storedWholeNumber((await settings.resolveEffective(key, { tenantId: tenantId ?? null })).value);
    const [maxRetries, totalBudgetMs, liveMaxRetries, liveTotalBudgetMs] = await Promise.all([
      read(INFERENCE_RETRY_MAX_RETRIES_KEY),
      read(INFERENCE_RETRY_TOTAL_BUDGET_MS_KEY),
      read(INFERENCE_RETRY_LIVE_MAX_RETRIES_KEY),
      read(INFERENCE_RETRY_LIVE_TOTAL_BUDGET_MS_KEY),
    ]);
    if (maxRetries === null || totalBudgetMs === null || liveMaxRetries === null || liveTotalBudgetMs === null) return null;
    return {
      batch: { maxRetries, totalBudgetMs },
      live: { maxRetries: liveMaxRetries, totalBudgetMs: liveTotalBudgetMs },
    };
  } catch (error) {
    logger.warn({ message: 'Inference retry settings could not be read', tenantId, error: error instanceof Error ? error.name : 'unknown' });
    return null;
  }
}

/** TASK-1168 — the per-task override of `inference.platformDefaults.follow`, by task key. */
const PLATFORM_DEFAULTS_OVERRIDE_KEY: Record<'text.generation' | 'stt.transcribe' | 'tts.synthesize', string> = {
  'text.generation': INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_GENERATION_KEY,
  'stt.transcribe': INFERENCE_PLATFORM_DEFAULTS_FOLLOW_SPEECH_TO_TEXT_KEY,
  'tts.synthesize': INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_TO_SPEECH_KEY,
};

/**
 * TASK-1168 (OD-2) — whether the platform default may serve this tenant for this task: the task's
 * override when it says `on` or `off`, else the tenant-wide switch. Both resolve tenant → SYSTEM →
 * descriptor default through the registry.
 *
 * `true` (today's behaviour) when nothing is wired, when a value is not one the descriptor allows, or
 * when the read fails: the descriptor is `open-to-default`, and a settings outage must not take the
 * last tier away from every tenant at once. The failure is logged.
 */
export async function readFollowPlatformDefaults(
  settings: Pick<EffectiveSettingsService, 'resolveEffective'> | undefined,
  tenantId: string | null | undefined,
  taskKey: keyof typeof PLATFORM_DEFAULTS_OVERRIDE_KEY,
  logger: Pick<Logger, 'warn'>,
): Promise<boolean> {
  if (!settings) return true;
  try {
    const ctx = { tenantId: tenantId ?? null };
    const [override, follow] = await Promise.all([
      settings.resolveEffective(PLATFORM_DEFAULTS_OVERRIDE_KEY[taskKey], ctx),
      settings.resolveEffective(INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY, ctx),
    ]);
    if (override.value === 'on') return true;
    if (override.value === 'off') return false;
    return follow.value !== false;
  } catch (error) {
    logger.warn({
      message: 'Platform-defaults switch could not be read; the platform default stays in the chain',
      tenantId,
      taskKey,
      error: error instanceof Error ? error.name : 'unknown',
    });
    return true;
  }
}

/**
 * Whether a chain walker may start the next candidate (AC-23). The first candidate always runs:
 * the budget governs what comes after the attempt the call exists to make.
 */
export function chainBudgetAllows(lane: InferenceRetryLane | undefined, startedAtMs: number, nowMs: number = Date.now()): boolean {
  return !lane || nowMs - startedAtMs < lane.totalBudgetMs;
}

/** The fixed name of a call that stopped because its budget was spent (AC-23). */
export const INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE = 'INFERENCE_RETRY_BUDGET_EXHAUSTED';
