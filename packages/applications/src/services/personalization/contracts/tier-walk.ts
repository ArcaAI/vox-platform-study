/**
 * TASK-1102 stage C — the one tier walk shared by the document-template and the
 * writing-style resolvers (OD-10 c), so both apply the same order, the same
 * skip rule and the same provenance.
 *
 * Callers build the ordered step list themselves (exact visit type before `''`
 * inside a tier, OD-6) and pass the terminal fallback. The walk is pure: no
 * logging, no I/O of its own; `onSkip` lets the caller log PHI-free fields.
 */

/** Which tier supplied the value (OD-10 c; `explicit` = the sticky choice, OD-5). */
export type TierResolvedFrom = 'explicit' | 'doctor' | 'department' | 'tenant' | 'default' | 'none';

/** How the tier supplied it. */
export type TierResolvedVia = 'choice' | 'binding' | 'workflow' | 'tenant-default' | 'builtin' | 'profile';

export interface TierStep<T> {
  tier: TierResolvedFrom;
  via: TierResolvedVia;
  /** The visit-type key this step matches (`''` = any), or null for steps without a visit axis. */
  matchedKey: string | null;
  /** PHI-free label for skip records and logs, e.g. `department/any`. */
  label: string;
  /** Loads this step's candidate; null/undefined = nothing configured at this step. */
  load: () => T | null | undefined | Promise<T | null | undefined>;
  /** Optional re-check of a loaded candidate (e.g. "still servable"); false skips it. */
  accept?: (value: T) => boolean | Promise<boolean>;
}

export interface TierSkip {
  label: string;
  /** `rejected` = loaded but failed `accept`; `error` = `load` or `accept` threw. */
  reason: 'rejected' | 'error';
}

export interface TierFallback<T> {
  tier: TierResolvedFrom;
  via: TierResolvedVia;
  value: T;
}

export interface TierWalkResult<T> {
  value: T;
  tier: TierResolvedFrom;
  via: TierResolvedVia;
  matchedKey: string | null;
  /** The winning step's label, or null when the fallback answered (added at TASK-1102 W3 integration). */
  label: string | null;
  /** Steps that had a candidate but were skipped, in walk order. */
  skipped: TierSkip[];
}

/**
 * Walks `steps` in order and returns the first accepted candidate, else
 * `fallback`. Never throws: a failing step is recorded as skipped and the walk
 * continues.
 */
export async function walkTiers<T, F = T>(
  steps: readonly TierStep<T>[],
  fallback: TierFallback<F>,
  options: { onSkip?: (skip: TierSkip) => void } = {},
): Promise<TierWalkResult<T | F>> {
  const skipped: TierSkip[] = [];
  const skip = (entry: TierSkip): void => {
    skipped.push(entry);
    options.onSkip?.(entry);
  };

  for (const step of steps) {
    let candidate: T | null | undefined;
    try {
      candidate = await step.load();
    } catch {
      skip({ label: step.label, reason: 'error' });
      continue;
    }
    if (candidate === null || candidate === undefined) {
      continue;
    }
    try {
      if (step.accept && !(await step.accept(candidate))) {
        skip({ label: step.label, reason: 'rejected' });
        continue;
      }
    } catch {
      skip({ label: step.label, reason: 'error' });
      continue;
    }
    return { value: candidate, tier: step.tier, via: step.via, matchedKey: step.matchedKey, label: step.label, skipped };
  }

  return { value: fallback.value, tier: fallback.tier, via: fallback.via, matchedKey: null, label: null, skipped };
}
