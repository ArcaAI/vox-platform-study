/**
 * TASK-1178 C-4 (AC-8) — `recommendReplicas()`, the pure half of the autoscale recommendation, and
 * `signalWindows()`, which turns a Prometheus range series into the value and how long it has been
 * above / below the target. Rules: tests/contracts/vllm-autoscale.fixture.json `$comment` (normative).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VllmAutoscalePolicy, VllmAutoscaleRecommendation } from '../IVllmAutoscaleService';
import { recommendReplicas, signalWindows, type RecommendReplicasInput } from '../vllm-autoscale.recommend';

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../tests/contracts/vllm-autoscale.fixture.json'), 'utf8')) as {
  response: { policy: VllmAutoscalePolicy; recommendation: VllmAutoscaleRecommendation; signal: { value: number; aboveTargetSeconds: number } };
  $noPolicyExample: { recommendation: VllmAutoscaleRecommendation };
};
const POLICY = FIXTURE.response.policy; // min 1, max 3, final_text_p95, target 1.0, up 120 s, down 900 s

const input = (patch: Partial<RecommendReplicasInput> & { value?: number | null; above?: number | null; below?: number | null }): RecommendReplicasInput => ({
  policy: 'policy' in patch ? patch.policy! : POLICY,
  signal: { value: patch.value === undefined ? 1.44 : patch.value, aboveTargetSeconds: patch.above ?? 0, belowTargetSeconds: patch.below ?? 0 },
  runningReplicas: patch.runningReplicas ?? 2,
  fitReplicas: patch.fitReplicas ?? 3,
  cardHint: 'cardHint' in patch ? patch.cardHint! : { index: 2, freeMiB: 39834, copies: 1 },
});

describe('recommendReplicas — the fixture', () => {
  it('reproduces the fixture recommendation exactly (scale_up, 2 running, 3 fit, GPU 2)', () => {
    expect(recommendReplicas(input({ value: 1.44, above: 720 }))).toEqual(FIXTURE.response.recommendation);
  });

  it('reproduces the no-policy example exactly', () => {
    expect(recommendReplicas(input({ policy: null, value: null, above: null, runningReplicas: 1, fitReplicas: 1, cardHint: null }))).toEqual(
      FIXTURE.$noPolicyExample.recommendation,
    );
  });
});

describe('recommendReplicas — table', () => {
  const rows: Array<[string, Parameters<typeof input>[0], Partial<VllmAutoscaleRecommendation>, RegExp]> = [
    ['no series → none, with the reason', { value: null, above: null }, { action: 'none', replicas: 2, cardHint: null }, /No final-text p95 series/],
    ['above target but inside the scale-up window → none', { value: 1.44, above: 60 }, { action: 'none', replicas: 2, cardHint: null }, /waits 2 min before scaling up/],
    ['above target exactly at the window → scale_up', { value: 1.44, above: 120 }, { action: 'scale_up', replicas: 3 }, /3 replicas fit now/],
    ['scale_up is clamped to max', { value: 4, above: 600, fitReplicas: 8, cardHint: { index: 1, freeMiB: 9000, copies: 6 } }, { action: 'scale_up', replicas: 3 }, /fit now/],
    ['scale_up is clamped to fitReplicas', { value: 4, above: 600, runningReplicas: 1, fitReplicas: 2, cardHint: { index: 0, freeMiB: 7000, copies: 1 } }, { action: 'scale_up', replicas: 2 }, /2 replicas fit now: the 1 running plus 1 on GPU 0/],
    ['above target at max → none', { value: 2, above: 600, runningReplicas: 3, fitReplicas: 3, cardHint: null }, { action: 'none', replicas: 3, cardHint: null }, /already at its maximum of 3/],
    ['above target, nothing fits → none', { value: 2, above: 600, fitReplicas: 2, cardHint: null }, { action: 'none', replicas: 2, cardHint: null }, /No card has room/],
    ['below target inside the scale-down window → none', { value: 0.3, below: 300 }, { action: 'none', replicas: 2 }, /waits 15 min before scaling down/],
    ['below target past the window → scale_down, no card hint', { value: 0.3, below: 900 }, { action: 'scale_down', replicas: 1, cardHint: null }, /below the 1\.0 s target/],
    ['scale_down never goes under min', { value: 0.1, below: 900, runningReplicas: 3 }, { action: 'scale_down', replicas: 1 }, /1 replica should hold/],
    ['below target at min → none', { value: 0.3, below: 900, runningReplicas: 1 }, { action: 'none', replicas: 1 }, /minimum of 1/],
    ['below target but one fewer would not hold it → none', { value: 0.9, below: 900 }, { action: 'none', replicas: 2 }, /One fewer replica would not hold/],
    ['at target → none', { value: 1.0 }, { action: 'none', replicas: 2 }, /at the 1\.0 s target/],
    ['under min → scale_up to min', { value: 0.2, below: 900, runningReplicas: 0, fitReplicas: 2, cardHint: { index: 0, freeMiB: 9000, copies: 2 } }, { action: 'scale_up', replicas: 1 }, /below the policy minimum of 1/],
    // TASK-1178 F-4 — an IDLE pool (series present, no requests: value 0) is below target, not "no series".
    ['idle (0, no requests) inside the scale-down window → none, waiting', { value: 0, below: 300 }, { action: 'none', replicas: 2 }, /^Final-text p95: no requests in the window for 5 min, below the 1\.0 s target; the policy waits 15 min before scaling down\.$/],
    ['idle past the window → scale_down to min', { value: 0, below: 900, runningReplicas: 3 }, { action: 'scale_down', replicas: 1, cardHint: null }, /^Final-text p95: no requests in the window for 15 min, below the 1\.0 s target\. 1 replica should hold it\.$/],
    ['idle at min → none', { value: 0, below: 900, runningReplicas: 1 }, { action: 'none', replicas: 1 }, /no requests in the window.*minimum of 1/],
    ['absent (null) stays "no series", not idle', { value: null, below: null }, { action: 'none', replicas: 2 }, /^No final-text p95 series/],
    ['over max → scale_down to max', { value: 1.5, above: 600, runningReplicas: 5, fitReplicas: 5, cardHint: null }, { action: 'scale_down', replicas: 3, cardHint: null }, /above the policy maximum of 3/],
  ];
  for (const [what, patch, expected, reason] of rows) {
    it(what, () => {
      const r = recommendReplicas(input(patch));
      expect(r).toMatchObject(expected);
      expect(r.reason).toMatch(reason);
      if (r.action !== 'scale_up') expect(r.cardHint).toBeNull();
      expect(r.fitReplicas).toBe(input(patch).fitReplicas);
    });
  }

  it('names other signals in their own units', () => {
    const rps = recommendReplicas(input({ policy: { ...POLICY, signal: 'rps_per_replica', target: 4 }, value: 6.5, above: 300 }));
    expect(rps.reason).toMatch(/^Requests per replica has been 6\.5 req\/s, above the 4 req\/s target, for 5 min\./);
    const queue = recommendReplicas(input({ policy: { ...POLICY, signal: 'queue_depth', target: 2 }, value: null }));
    expect(queue.reason).toMatch(/No queue depth series/);
  });

  it('TASK-1178 F-4 — idle rps_per_replica (0 req/s) reads as no requests too; an empty queue does not', () => {
    const rps = recommendReplicas(input({ policy: { ...POLICY, signal: 'rps_per_replica', target: 4 }, value: 0, below: 900 }));
    expect(rps).toMatchObject({ action: 'scale_down', replicas: 1 });
    expect(rps.reason).toMatch(/^Requests per replica: no requests in the window for 15 min, below the 4 req\/s target\./);
    const queue = recommendReplicas(input({ policy: { ...POLICY, signal: 'queue_depth', target: 2 }, value: 0, below: 900 }));
    expect(queue.reason).toMatch(/^Queue depth has been 0 requests, below the 2 requests target/);
  });

  it('says when the spare copies are spread over several cards', () => {
    const r = recommendReplicas(input({ value: 4, above: 600, runningReplicas: 1, fitReplicas: 3, cardHint: { index: 2, freeMiB: 9000, copies: 1 } }));
    expect(r.reason).toMatch(/3 replicas fit now: the 1 running plus 2 more, 1 of them on GPU 2\./);
    expect(r.cardHint).toEqual({ index: 2, freeMiB: 9000 });
  });
});

describe('signalWindows', () => {
  const series = (values: number[], step = 30, t0 = 1_000_000) => values.map((value, i) => ({ t: t0 + i * step, value }));

  it('no points (or only NaN) → null value and null windows', () => {
    expect(signalWindows([], 1, 30)).toEqual({ value: null, aboveTargetSeconds: null, belowTargetSeconds: null });
    expect(signalWindows(series([Number.NaN, Number.NaN]), 1, 30)).toEqual({ value: null, aboveTargetSeconds: null, belowTargetSeconds: null });
  });

  it('measures the trailing run above the target', () => {
    // 3 below, then 25 above: the run spans 24 steps of 30 s = 720 s.
    const r = signalWindows(series([0.5, 0.6, 0.7, ...Array(24).fill(1.3), 1.44]), 1, 30);
    expect(r).toEqual({ value: 1.44, aboveTargetSeconds: 720, belowTargetSeconds: 0 });
  });

  it('measures the trailing run below the target', () => {
    const r = signalWindows(series([2, 0.5, 0.4, 0.3]), 1, 30);
    expect(r).toEqual({ value: 0.3, aboveTargetSeconds: 0, belowTargetSeconds: 60 });
  });

  it('a gap in the series breaks the run', () => {
    const points = [...series([1.5, 1.5, 1.5]), { t: 1_000_000 + 300, value: 1.5 }, { t: 1_000_000 + 330, value: 1.6 }];
    expect(signalWindows(points, 1, 30).aboveTargetSeconds).toBe(30);
  });
});
