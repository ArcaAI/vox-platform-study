import { describe, expect, it } from 'vitest';
import { L0_PARALLEL_GAIN, suggestForNode, type NodeCapacity } from '../note-parallel-suggestion';

/**
 * TASK-1069 P-11 — the capacity-based suggestion for note parallelism. Pure arithmetic over what the
 * serving plan declares (decode slots, the KV pool LM Studio shares across them — `kv_unified`, the
 * user-lane fraction of it) and, when an operator has measured it, per-stream vs aggregate decode.
 */

const DEV: NodeCapacity = { slug: 'gemma-4-e2b-it-qat', gpu: 1, slots: 8, liveLaneSlots: 2, kvPoolTokens: 65536, finalizeKvFraction: 0.5 };

describe('suggestForNode', () => {
  it('on the dev GPU (8 slots, 65,536 pool, half to the user lane) suggests 3 groups and 1 note at a time', () => {
    const s = suggestForNode(DEV);
    expect(s.finalizeKvBudgetTokens).toBe(32768);
    expect(s.userLaneSlots).toBe(6);
    expect(s.gain).toEqual({ value: L0_PARALLEL_GAIN, source: 'heuristic' });
    expect(s.maxGroups).toBe(3);
    expect(s.maxConcurrentNotes).toBe(1);
    expect(s.enabled).toBe(true);
    // The arithmetic is shown, not just the answer.
    expect(s.arithmetic.join('\n')).toContain('floor(65,536 × 0.5) = 32,768');
    expect(s.arithmetic.join('\n')).toContain('8 − 2 live = 6');
  });

  it('suggests fewer groups when the KV budget cannot hold three prompts at once', () => {
    const s = suggestForNode({ ...DEV, kvPoolTokens: 40000 });
    expect(s.finalizeKvBudgetTokens).toBe(20000);
    expect(s.maxGroups).toBe(2);
  });

  it('suggests parallel notes OFF when not even two groups fit', () => {
    const s = suggestForNode({ ...DEV, kvPoolTokens: 24000 });
    expect(s.enabled).toBe(false);
    expect(s.maxConcurrentNotes).toBeGreaterThanOrEqual(1);
  });

  it('follows a measured throughput: no parallel gain means no groups', () => {
    const s = suggestForNode({ ...DEV, measured: { perStreamTokS: 60, aggregateTokS: 62 } });
    expect(s.gain).toEqual({ value: 62 / 60, source: 'measured' });
    expect(s.enabled).toBe(false);
  });

  it('a big node runs more notes at once', () => {
    const s = suggestForNode({ ...DEV, slots: 16, liveLaneSlots: 2, kvPoolTokens: 262144, measured: { perStreamTokS: 50, aggregateTokS: 150 } });
    expect(s.maxGroups).toBe(3);
    expect(s.maxConcurrentNotes).toBe(4);
  });
});
