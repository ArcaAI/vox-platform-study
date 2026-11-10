/**
 * TASK-1150 AC-20 — the walk a caller makes after its selected text model failed, for the callers
 * that hold a selection rather than the spec: the finalize path, the pre-summary job and the three
 * assigned-agent live hops. Each candidate is tried with its own credential and locality, which the
 * `attempt` callback builds; the budget gates STARTING one (AC-23).
 */
import { HttpException, type Logger } from '@nestjs/common';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from '../agent/platform-defaults-off.exception';
import { INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE, chainBudgetAllows } from '../agent/inference-policy';
import { textGuardrailStop } from '../consultation/live-documentation/live-guardrail';
import type { TextFallbackWalk, TextSelection } from './harness-policy.service';

/** What decides where a call goes: two connections may serve one wire id, and are different endpoints. */
function dispatchKey(selection: Pick<TextSelection, 'provider' | 'model' | 'providerOverride'>): string {
  const override = selection.providerOverride;
  return [selection.provider, selection.model, override?.funding ?? '', override?.base_url ?? '', override?.deployment_name ?? '', override?.connection_id ?? ''].join('::');
}

/**
 * Only an answer FROM TEXT is a reason to try another model. A safety stop never is: the next model
 * would be handed the content the guardrail just refused. Nor is an aborted call, or a refusal of
 * this gateway's own such as a spent quota.
 */
export function mayWalkPastTextFailure(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted || error instanceof HttpException || textGuardrailStop(error)) return false;
  return typeof (error as { response?: { status?: unknown } } | null)?.response?.status === 'number';
}

/** The first candidate that serves, or `null` when none did and the caller's own failure stands. */
export async function walkTextFallbacks<T>(input: {
  /** The selection that just failed: a repeat of that very endpoint is not a next candidate. */
  failed?: Pick<TextSelection, 'provider' | 'model' | 'providerOverride' | 'agentSlug'>;
  walk: TextFallbackWalk;
  startedAtMs: number;
  /** Names the path in the logs. */
  lane: string;
  logger: Pick<Logger, 'warn'>;
  attempt: (fallback: TextSelection) => Promise<T>;
  /** Whether this candidate's failure lets the walk go on. */
  mayContinue?: (error: unknown) => boolean;
  /** Named in the log when the walk ends in a platform-defaults-off stop (TASK-1169 AC-22). */
  tenantId?: string;
}): Promise<{ value: T } | null> {
  const { failed, walk, startedAtMs, lane, logger, attempt, mayContinue, tenantId } = input;
  let lastError: unknown;
  let stopped = false;
  const failedKey = failed ? dispatchKey(failed) : null;
  for (const fallback of walk.selections) {
    if (dispatchKey(fallback) === failedKey) continue;
    if (!chainBudgetAllows(walk.retry, startedAtMs)) {
      logger.warn({
        message: `TEXT ${lane} chain stopped: the time limit for starting attempts is spent`,
        code: INFERENCE_RETRY_BUDGET_EXHAUSTED_CODE,
        budgetMs: walk.retry?.totalBudgetMs,
        nextKind: fallback.candidateKind,
      });
      stopped = true;
      break;
    }
    try {
      const value = await attempt(fallback);
      logger.warn({ message: `Primary TEXT ${lane} call failed; served via a fallback candidate`, fallbackProvider: fallback.provider, kind: fallback.candidateKind });
      return { value };
    } catch (error) {
      logger.warn({
        message: `TEXT ${lane} fallback candidate also failed`,
        kind: fallback.candidateKind,
        fallbackError: error instanceof Error ? error.message : String(error),
      });
      lastError = error;
      if (mayContinue && !mayContinue(error)) {
        stopped = true;
        break;
      }
    }
  }
  // TASK-1169 AC-22 — the tenant's switch left the platform default out and nothing else served: say so,
  // rather than letting the caller's own failure stand for a cause it did not have.
  if (walk.platformDefaultsOff && !stopped) {
    logger.warn({ message: `TEXT ${lane} chain exhausted with the platform default left out`, code: PLATFORM_DEFAULTS_OFF, reason: PLATFORM_DEFAULTS_OFF_REASON, tenantId, taskKey: 'text.generation' });
    throw new PlatformDefaultsOffException('text.generation', failed?.agentSlug ?? lane, lastError);
  }
  return null;
}
