/**
 * TASK-1178 C-4 (AC-8) — the PURE half of the vLLM autoscale recommendation. No I/O, no clock.
 * Imported by `VllmAutoscaleService` (lane G2) and the services overview (lane G1).
 *
 * Rules (tests/contracts/vllm-autoscale.fixture.json `$comment`, normative):
 *  - no policy → `none`; no signal series → `none`, with the reason;
 *  - scale_up only once the signal has been above target for `scaleUpAfterSeconds`; scale_down only
 *    once it has been below target for `scaleDownAfterSeconds`;
 *  - `replicas` is clamped to [min, max] and, going up, to `fitReplicas`;
 *  - `cardHint` only on scale_up.
 * How many replicas: the proportional rule (`ceil(running × value / target)`), at least one more going up.
 * Outside [min, max] the bound wins whatever the signal says (still subject to `fitReplicas` going up).
 * TASK-1178 F-4: a request-based signal (`final_text_p95`, `rps_per_replica`) at 0 is an IDLE pool — series
 * present, no requests in the window — and reads as below target; `null` (no series) stays `none`.
 */
import type { VllmAutoscaleAction, VllmAutoscalePolicy, VllmAutoscaleRecommendation, VllmAutoscaleSignalName } from './IVllmAutoscaleService';

export const AUTOSCALE_SIGNAL_UNITS: Record<VllmAutoscaleSignalName, string> = {
  final_text_p95: 's',
  rps_per_replica: 'req/s',
  queue_depth: 'requests',
};

const SIGNAL_LABELS: Record<VllmAutoscaleSignalName, string> = {
  final_text_p95: 'Final-text p95',
  rps_per_replica: 'Requests per replica',
  queue_depth: 'Queue depth',
};

export interface RecommendReplicasInput {
  /** `null` = no policy saved for the pool. */
  policy: VllmAutoscalePolicy | null;
  signal: { value: number | null; aboveTargetSeconds: number | null; belowTargetSeconds: number | null };
  runningReplicas: number;
  /** Running replicas + extra copies that fit under the headroom line of some card now. */
  fitReplicas: number;
  /** The card with the most free memory that fits one more copy (`copies` = how many fit on it); `null` when none fits. */
  cardHint: { index: number; freeMiB: number; copies?: number } | null;
}

/** Trailing values of a range series: the last value and how long the signal has been above / below `target`. */
export interface SignalWindows {
  value: number | null;
  aboveTargetSeconds: number | null;
  belowTargetSeconds: number | null;
}

/** Signals that are 0 only when the pool served no request in the window. */
const REQUEST_SIGNALS: ReadonlySet<VllmAutoscaleSignalName> = new Set(['final_text_p95', 'rps_per_replica']);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function formatValue(value: number, unit: string): string {
  const n = Math.round(value * 100) / 100;
  const text = unit === 's' && Number.isInteger(n) ? n.toFixed(1) : String(n);
  return unit === 'requests' ? `${text} ${n === 1 ? 'request' : 'requests'}` : `${text} ${unit}`;
}

function formatDuration(seconds: number): string {
  return seconds < 120 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
}

export function recommendReplicas(input: RecommendReplicasInput): VllmAutoscaleRecommendation {
  const { policy, signal, runningReplicas: running, fitReplicas: fit } = input;
  const result = (action: VllmAutoscaleAction, replicas: number, reason: string): VllmAutoscaleRecommendation => ({
    action,
    replicas,
    fitReplicas: fit,
    cardHint: action === 'scale_up' && input.cardHint ? { index: input.cardHint.index, freeMiB: input.cardHint.freeMiB } : null,
    reason,
  });
  if (!policy) return result('none', running, 'No autoscale policy is saved for this pool.');

  const { minReplicas: min, maxReplicas: max, target } = policy;
  const unit = AUTOSCALE_SIGNAL_UNITS[policy.signal];
  const label = SIGNAL_LABELS[policy.signal];
  const { value } = signal;
  if (value === null) {
    const lower = label.charAt(0).toLowerCase() + label.slice(1);
    return result('none', running, `No ${lower} series in Prometheus for this pool, so there is no recommendation.`);
  }

  const fitSentence = (): string => {
    const extra = fit - running;
    const hint = input.cardHint;
    if (!hint || extra <= 0) return '';
    const where =
      hint.copies === undefined || hint.copies >= extra
        ? `${extra} on GPU ${hint.index}`
        : `${extra} more, ${hint.copies} of them on GPU ${hint.index}`;
    return ` ${plural(fit, 'replica')} fit now: the ${running} running plus ${where}.`;
  };
  const scaleUpTo = (wanted: number, why: string): VllmAutoscaleRecommendation => {
    const replicas = Math.min(wanted, max, fit);
    if (replicas <= running) {
      const blocked = running >= max ? ` The pool is already at its maximum of ${max} replicas.` : ' No card has room for another copy.';
      return result('none', running, why + blocked);
    }
    return result('scale_up', replicas, why + fitSentence());
  };

  // The bounds win whatever the signal says.
  if (running < min) return scaleUpTo(min, `${running} running, below the policy minimum of ${min}.`);
  if (running > max) return result('scale_down', max, `${running} running, above the policy maximum of ${max}.`);

  const now = formatValue(value, unit);
  const goal = formatValue(target, unit);
  const proportional = Math.ceil((running * value) / target);

  if (value > target) {
    const above = signal.aboveTargetSeconds ?? 0;
    const lead = `${label} has been ${now}, above the ${goal} target, for ${formatDuration(above)}.`;
    if (above < policy.scaleUpAfterSeconds) {
      return result('none', running, `${lead.slice(0, -1)}; the policy waits ${formatDuration(policy.scaleUpAfterSeconds)} before scaling up.`);
    }
    return scaleUpTo(Math.max(running + 1, proportional), lead);
  }
  if (value < target) {
    const below = signal.belowTargetSeconds ?? 0;
    const idle = value === 0 && REQUEST_SIGNALS.has(policy.signal);
    const lead = idle
      ? `${label}: no requests in the window for ${formatDuration(below)}, below the ${goal} target.`
      : `${label} has been ${now}, below the ${goal} target, for ${formatDuration(below)}.`;
    if (below < policy.scaleDownAfterSeconds) {
      return result('none', running, `${lead.slice(0, -1)}; the policy waits ${formatDuration(policy.scaleDownAfterSeconds)} before scaling down.`);
    }
    if (running <= min) return result('none', running, `${lead} The pool is already at its minimum of ${min}.`);
    const replicas = Math.max(min, proportional);
    if (replicas >= running) return result('none', running, `${lead} One fewer replica would not hold the target.`);
    return result('scale_down', replicas, `${lead} ${plural(replicas, 'replica')} should hold it.`);
  }
  return result('none', running, `${label} is ${now}, at the ${goal} target.`);
}

/**
 * The last value of a range series and the length of the trailing run above / below `target`
 * (last sample time minus the run's first sample time). Non-finite samples (an empty histogram's
 * NaN) are dropped; a gap of more than 1.5 steps breaks a run. No sample → all `null`.
 */
export function signalWindows(points: Array<{ t: number; value: number }>, target: number, stepSeconds: number): SignalWindows {
  const samples = points.filter((p) => Number.isFinite(p.value)).sort((a, b) => a.t - b.t);
  const last = samples[samples.length - 1];
  if (!last) return { value: null, aboveTargetSeconds: null, belowTargetSeconds: null };
  const run = (holds: (v: number) => boolean): number => {
    if (!holds(last.value)) return 0;
    let start = last;
    for (let i = samples.length - 2; i >= 0; i--) {
      const p = samples[i];
      if (!holds(p.value) || start.t - p.t > stepSeconds * 1.5) break;
      start = p;
    }
    return last.t - start.t;
  };
  return { value: last.value, aboveTargetSeconds: run((v) => v > target), belowTargetSeconds: run((v) => v < target) };
}
