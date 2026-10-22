/**
 * TASK-1092 D1 — a note start whose plan the composer refuses with `SAFETY_CHECK_UNAVAILABLE` (the
 * guardrail judge unavailable for longer than the governed bound) fails the consultation's
 * processing with that reason and refuses the start, exactly like `NOTE_INPUT_EXCEEDS_CONTEXT` —
 * never a run started without a plan that would wait on the judge again.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConsultationProcessing } from '@arcaai/domains';
import { NoteGenerationService } from '../note-generation.service';
import { GenerationTrigger } from '../types';

function build(code: string) {
  const composer = { composeNotePlan: vi.fn().mockRejectedValue(new ServiceUnavailableException({ code, message: 'refused', retryable: true })) };
  const moduleRef = {
    get: vi.fn((token: { name?: string }) => {
      if (token?.name === 'HarnessInternalService') return composer;
      throw new Error('not wired');
    }),
  };
  const gateway = { start: vi.fn().mockResolvedValue({ workflowId: 'wf' }) };
  const lifecycleGate = { setProcessing: vi.fn().mockResolvedValue(undefined) };
  const service = new NoteGenerationService(
    { findById: vi.fn().mockResolvedValue({ id: 'c1', tenantId: 't1', patientId: 'p1', metadata: null }) } as never,
    gateway as never,
    { emit: vi.fn() } as never,
    { run: vi.fn(), set: vi.fn(), get: vi.fn() } as never,
    undefined,
    moduleRef as never,
    lifecycleGate as never,
  );
  return { service, gateway, lifecycleGate };
}

const params = { consultationId: 'c1', tenantId: 't1', userId: 'doctor-1' };

describe('NoteGenerationService — SAFETY_CHECK_UNAVAILABLE fails the note start closed (TASK-1092 D1)', () => {
  it('sets processing FAILED with the reason and refuses the start', async () => {
    const { service, gateway, lifecycleGate } = build('SAFETY_CHECK_UNAVAILABLE');

    await expect(service.generate(GenerationTrigger.TRANSCRIPTION_CREATED, params)).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith('c1', ConsultationProcessing.FAILED, 'SAFETY_CHECK_UNAVAILABLE');
    expect(gateway.start).not.toHaveBeenCalled();
  });

  it('within the bound (GUARDRAIL_UNAVAILABLE) the start proceeds without a plan, as before', async () => {
    const { service, gateway, lifecycleGate } = build('GUARDRAIL_UNAVAILABLE');

    await service.generate(GenerationTrigger.TRANSCRIPTION_CREATED, params);

    expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
    expect(gateway.start).toHaveBeenCalledTimes(1);
  });
});
