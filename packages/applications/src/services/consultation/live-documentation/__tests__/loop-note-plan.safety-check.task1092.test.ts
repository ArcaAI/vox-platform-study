/**
 * TASK-1092 D1 — the default agentic loop's ending: a plan refused with `SAFETY_CHECK_UNAVAILABLE`
 * (the guardrail judge unavailable for longer than the governed bound) fails processing by name and
 * still ends the loop without a ref — the same fail-closed path as `NOTE_INPUT_EXCEEDS_CONTEXT`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConsultationProcessing } from '@arcaai/domains';
import { TenantSettingsService } from '../../../settings-registry/tenant-settings.service';
import { LoopContextSignalService } from '../../loop/loop-context-signal.service';

const CONSULTATION = 'consultation-1092';

function build(code: string) {
  const harnessGatewayService = {
    signalContextAdded: vi.fn().mockResolvedValue({ signaled: true }),
    signalConsultationEnding: vi.fn().mockResolvedValue({ signaled: true }),
    signalLoopCancel: vi.fn().mockResolvedValue({ signaled: true }),
  };
  const tenantSettings = new TenantSettingsService({ getValueFromCache: () => null, getTenantValueFromCache: () => null } as never);
  const composer = { composeNotePlan: vi.fn().mockRejectedValue(new ServiceUnavailableException({ code, message: 'refused' })) };
  const lifecycleGate = { setProcessing: vi.fn().mockResolvedValue(undefined), currentEncounterSeq: vi.fn() };
  const cls = { get: (key: string) => (key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'user-1' } : null) };
  const service = new LoopContextSignalService(
    harnessGatewayService as never,
    tenantSettings,
    { isFeatureEnabled: vi.fn(async () => true) } as never,
    cls as never,
    { findById: vi.fn().mockResolvedValue({ metadata: null }) } as never,
    composer as never,
    lifecycleGate as never,
  );
  return { service, harnessGatewayService, lifecycleGate };
}

describe('LoopContextSignalService — SAFETY_CHECK_UNAVAILABLE (TASK-1092 D1)', () => {
  it('fails processing with the reason and still ends the loop, without a ref', async () => {
    const { service, harnessGatewayService, lifecycleGate } = build('SAFETY_CHECK_UNAVAILABLE');

    await service.signalConsultationEnding(CONSULTATION, { reason: 'recording_stopped' });

    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.FAILED, 'SAFETY_CHECK_UNAVAILABLE');
    expect(harnessGatewayService.signalConsultationEnding).toHaveBeenCalledWith(CONSULTATION, { reason: 'recording_stopped' });
  });
});
