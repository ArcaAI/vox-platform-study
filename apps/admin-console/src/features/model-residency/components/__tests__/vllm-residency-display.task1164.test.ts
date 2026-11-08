/** TASK-1164 lane C — when a vLLM change counts as converged, and how a refusal reads. */

import { describe, expect, it } from 'vitest';
import { GatewayError } from '@/shared/api';
import { asVllmRefusal, vllmConvergence } from '../vllm-residency-display';
import { makePool, makeView, POD_A, POD_B, TURBO, viewWith, WHISPER } from './vllm-test-data';

describe('vllmConvergence', () => {
  it('is converged only when every live replica reports the target', () => {
    expect(vllmConvergence(makeView(), { pool: 'asr', modelRef: WHISPER, target: 'loaded' })).toEqual({
      converged: false,
      reached: 1,
      replicas: [
        { pod: POD_A, status: 'loaded' },
        { pod: POD_B, status: 'loading' },
      ],
    });
    expect(vllmConvergence(viewWith(WHISPER, { [POD_A]: 'loaded', [POD_B]: 'loaded' }), { pool: 'asr', modelRef: WHISPER, target: 'loaded' }).converged).toBe(true);
  });

  it('treats a model missing from the pool as absent on every replica', () => {
    const view = makeView({ pools: [makePool({ models: [] })] });
    expect(vllmConvergence(view, { pool: 'asr', modelRef: TURBO, target: 'absent' })).toMatchObject({ converged: true, reached: 2 });
  });

  it('never counts unknown heartbeats, a missing pool or no live replica as done', () => {
    const change = { pool: 'asr', modelRef: TURBO, target: 'absent' as const };
    expect(vllmConvergence(makeView({ heartbeat: 'unavailable' }), change).converged).toBe(false);
    expect(vllmConvergence(makeView({ pools: [] }), change).converged).toBe(false);
    expect(vllmConvergence(makeView({ pools: [makePool({ replicas: [] })] }), change).converged).toBe(false);
    expect(vllmConvergence(undefined, change).converged).toBe(false);
  });
});

describe('asVllmRefusal', () => {
  it('is null for a failure that is not a named vLLM refusal', () => {
    expect(asVllmRefusal(new GatewayError(500, 'boom'), WHISPER)).toBeNull();
    expect(asVllmRefusal(new GatewayError(409, 'x', 'Conflict', { code: 'IN_FLIGHT', message: 'x' }), WHISPER)).toBeNull();
  });

  it('keeps the pools of POOL_REQUIRED for the picker', () => {
    const refusal = asVllmRefusal(new GatewayError(400, 'x', 'Bad Request', { code: 'POOL_REQUIRED', message: 'x', pools: ['asr', 'asr-b'] }), WHISPER);
    expect(refusal).toMatchObject({ code: 'POOL_REQUIRED', pools: ['asr', 'asr-b'] });
  });
});
