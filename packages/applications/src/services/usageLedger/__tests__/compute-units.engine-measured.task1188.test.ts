/**
 * TASK-1188 P3-OD-2 — a remote engine's OWN measured decode time is the GPU figure of the call.
 *
 * The vLLM ASR pool reports `x_hope.decode_ms`; apps/stt now forwards it as `engineMs` +
 * `engineDevice` (batch callback) and `engine_ms` / `engine_device` (streaming segments), only when
 * measured. `processingTimeSeconds` on `device` stays the STT service's own occupancy. Both are
 * appended by the ONE shared helper: the measured engine time becomes its own compute row
 * (GPU_SECOND on cuda/mps), beside the service's CPU_SECOND row; on the same unit the two add up
 * (a row key is per unit, so two rows of one unit would collide).
 */
import { describe, expect, it } from 'vitest';
import { AiCapability, AiCostBasis, AiDeploymentKind, AiUsageUnit } from '@arcaai/domains';

import { appendComputeAndByteUnits } from '../compute-units';

const batch = (deployment: AiDeploymentKind, costBasis?: AiCostBasis) => ({
  common: {
    tenantId: 't-1',
    idempotencyKey: 'stt:job:j-1',
    occurredAt: new Date('2026-11-23T10:00:00.000Z'),
    capability: AiCapability.STT,
    operation: 'transcribe.batch' as const,
    provider: 'vllm',
    deployment,
    ...(costBasis ? { costBasis } : {}),
  },
  units: [{ unit: AiUsageUnit.AUDIO_SECOND, quantity: 42.5 }],
});

const compute = (units: Array<{ unit: AiUsageUnit; quantity: unknown; attributesJson?: unknown }>) =>
  units.filter((line) => line.unit === AiUsageUnit.CPU_SECOND || line.unit === AiUsageUnit.GPU_SECOND);

describe('appendComputeAndByteUnits — measured engine time (TASK-1188 P3-OD-2)', () => {
  it('adds the engine’s measured GPU seconds beside the service’s own CPU seconds', () => {
    const { batch: out } = appendComputeAndByteUnits(batch(AiDeploymentKind.SELF_HOSTED), {
      seconds: 3.2,
      device: 'cpu',
      remoteEngineMs: 1840,
      remoteEngineDevice: 'cuda',
    });
    expect(compute(out.units)).toEqual([
      { unit: AiUsageUnit.CPU_SECOND, quantity: '3.200', attributesJson: { device: 'cpu' } },
      { unit: AiUsageUnit.GPU_SECOND, quantity: '1.840', attributesJson: { device: 'cuda' } },
    ]);
  });

  it('sums into one row when both readings land on the same unit', () => {
    const { batch: out } = appendComputeAndByteUnits(batch(AiDeploymentKind.SELF_HOSTED), {
      seconds: 2,
      device: 'cuda',
      remoteEngineMs: 500,
      remoteEngineDevice: 'cuda',
    });
    expect(compute(out.units)).toEqual([{ unit: AiUsageUnit.GPU_SECOND, quantity: '2.500', attributesJson: { device: 'cuda' } }]);
  });

  it('ignores an engine reading with no recognised device, a zero, or on a non-self-hosted call (a vendor GPU is never ours)', () => {
    for (const measurements of [
      { remoteEngineMs: 1000, remoteEngineDevice: null },
      { remoteEngineMs: 1000, remoteEngineDevice: 'tpu' },
      { remoteEngineMs: 0, remoteEngineDevice: 'cuda' },
    ]) {
      const { batch: out } = appendComputeAndByteUnits(batch(AiDeploymentKind.SELF_HOSTED), { seconds: 1, device: 'cpu', ...measurements });
      expect(compute(out.units).map((line) => line.unit)).toEqual([AiUsageUnit.CPU_SECOND]);
    }
    const byok = appendComputeAndByteUnits(batch(AiDeploymentKind.BYOK, AiCostBasis.BYOK_NOTIONAL), {
      seconds: 1,
      device: 'cpu',
      remoteEngineMs: 1000,
      remoteEngineDevice: 'cuda',
    });
    expect(compute([...byok.batch.units, ...(byok.platformBatch?.units ?? [])]).map((line) => line.unit)).toEqual([AiUsageUnit.CPU_SECOND]);
  });
});
