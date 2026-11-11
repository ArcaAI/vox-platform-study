import { AuditAction } from '@arcaai/domains';
import { describe, expect, it } from 'vitest';
import { describeResidencyAudit } from '../residency-history';

/**
 * TASK-1178 AC-11 — the Operations feed lists pool, placement and autoscale changes. Those services
 * audit `vllm.*` / `autoscale.*` actions on the residency resource; history now reads them under the
 * `model-residency.` prefix. Placement status polls stay out (noise, the in-progress stepper shows them).
 */
const record = (data: Record<string, unknown>) => ({
  id: 'a1',
  createdAt: '2026-11-02T12:32:00Z',
  action: AuditAction.UPDATE,
  responsibleUserId: 'u1',
  data,
});

describe('describeResidencyAudit — TASK-1178 operations actions', () => {
  it.each([
    ['autoscale.update', 'model-residency.autoscale.update'],
    ['vllm.pool.upsert', 'model-residency.vllm.pool.upsert'],
    ['vllm.pool.delete', 'model-residency.vllm.pool.delete'],
    ['vllm.placement.apply', 'model-residency.vllm.placement.apply'],
  ])('reads %s as %s with its pool as the target', (named, expected) => {
    const row = describeResidencyAudit(record({ action: named, service: 'vllm', pool: 'asr', reason: 'Clinic peak' }));
    expect(row).toMatchObject({ action: expected, service: 'vllm', modelKey: null, device: 'asr', reason: 'Clinic peak', outcome: 'applied' });
  });

  it('keeps a placement apply outcome the record states', () => {
    const row = describeResidencyAudit(record({ action: 'vllm.placement.apply', service: 'vllm', outcome: 'unchanged' }));
    expect(row?.outcome).toBe('unchanged');
  });

  it('still drops placement status polls and unrelated actions', () => {
    expect(describeResidencyAudit(record({ action: 'vllm.placement.status', service: 'vllm' }))).toBeNull();
    expect(describeResidencyAudit(record({ action: 'something.else' }))).toBeNull();
  });

  it('leaves existing model-residency actions unchanged', () => {
    const row = describeResidencyAudit(record({ action: 'model-residency.load', service: 'stt', modelRef: 'whisper-large-v3', device: 'cuda:0' }));
    expect(row).toMatchObject({ action: 'model-residency.load', modelKey: 'whisper-large-v3', device: 'cuda:0', outcome: 'accepted' });
  });
});
