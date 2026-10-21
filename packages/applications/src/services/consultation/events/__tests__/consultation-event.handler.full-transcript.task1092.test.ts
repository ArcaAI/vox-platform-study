/**
 * TASK-1092 N3 (round 17) — on a GOVERNED consultation a session final announces the derived
 * FULL_TRANSCRIPT item, which is never one of the per-session aggregates. `resumedSessionPlan`
 * compared it with the newest aggregate and logged "not the newest recording … the newest one
 * re-finalises" — false: the FULL_TRANSCRIPT is the encounter re-finalisation's trigger
 * (`EncounterRefinalizeService`), and that log sent the round-17 triage after the wrong cause.
 * Nothing is started here either way; the log says who owns it.
 */
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';

import { ConsultationEventHandler } from '../consultation-event.handler';
import { DEFAULT_PIPELINE_CONFIG, type TranscriptionCreatedPayload } from '../consultation.events';

const CID = '92a611a5-0000-7000-8000-0000000000c1';
const FT = '01a15f65-962f-7451-acd9-75922c346f20';
const GOVERNED = {
  governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-bren-consultation' },
};
const aggregate = (id: string, minute: number) => ({
  id,
  content: 'Good morning.',
  createdAt: new Date(`2026-10-21T23:${minute}:00.000Z`),
  metaData: { subType: 'STT_AGGREGATE', sttSessionId: `stt-${id}` },
});

describe('TASK-1092 — a governed FULL_TRANSCRIPT trigger is left to the encounter re-finalisation', () => {
  it('starts nothing and does not call it a stale recording', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const consultation = { id: CID, tenantId: 'tenant-1', metadata: GOVERNED, status: 'RECORDING', currentEncounterSeq: 2 };
    const generate = vi.fn();
    const supersedeGoverningRun = vi.fn();
    const handler = new ConsultationEventHandler(
      { findById: vi.fn(async () => consultation), findByIdOrNull: vi.fn(async () => consultation) } as never,
      { emit: vi.fn() } as never,
      { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
      { generate, resolveConfig: vi.fn(async () => ({ ...DEFAULT_PIPELINE_CONFIG, autoSummaryEnabled: false })) } as never,
      {
        findById: vi.fn(async () => ({ id: FT, type: 'FULL_TRANSCRIPT', consultationId: CID, currentVersionNumber: 1 })),
        findByIdOrNull: vi.fn(async () => ({ id: FT, type: 'FULL_TRANSCRIPT', consultationId: CID, currentVersionNumber: 1 })),
        findTranscripts: vi.fn(async () => [aggregate('agg-e1', 57)]),
        findByType: vi.fn(async () => [{ id: 'draft-1', createdAt: new Date(), metaData: { subType: 'HARNESS_DRAFT' } }]),
      } as never,
      undefined,
      undefined,
      undefined,
      { getVersionsByChangeReason: vi.fn(async () => []) } as never,
      { supersedeGoverningRun } as never,
    );
    const payload: TranscriptionCreatedPayload = {
      consultationId: CID,
      tenantId: 'tenant-1',
      contextItemId: FT,
      timestamp: new Date().toISOString(),
      transcriptionSource: 'streaming',
    };

    await handler.handleTranscriptionCreated(payload);

    const messages = log.mock.calls.map(([entry]) => (entry as { message?: string }).message ?? String(entry));
    expect(supersedeGoverningRun).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(messages.some((m) => m.includes('not the newest recording'))).toBe(false);
    expect(messages.some((m) => m.includes('left to the encounter re-finalisation'))).toBe(true);
    log.mockRestore();
  });
});
