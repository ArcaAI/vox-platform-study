import { describe, expect, it, vi } from 'vitest';

import * as types from '@arcaai/types';

import { Transport } from '../core/transport';
import { ConflictError, TRANSCRIPT_READY_REASON, isConsultationNotStoppedError, isNoteReady, isTranscriptReadyForNote } from '../index';
import { ConsultationHandle, type ConsultationHandleDeps } from '../resources/consultation-handle';

const BASE = 'http://localhost:8868';

function build(open: Record<string, unknown>, respond?: () => Response) {
  const fetchImpl = vi.fn<typeof fetch>(async () => respond!());
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, sleep: async () => undefined, random: () => 0.5, maxRetries: 0 });
  const deps = { transport, stt: {} as never, fetch: fetchImpl } as ConsultationHandleDeps;
  return new ConsultationHandle({ id: 'c1', patientId: 'p1', status: 'STOPPED', processing: 'IDLE', version: 3, ...open } as never, deps);
}

describe('vocabulary parity with @arcaai/types', () => {
  it('mirrors TRANSCRIPT_READY_REASON and isTranscriptReadyForNote', () => {
    expect(TRANSCRIPT_READY_REASON).toBe(types.TRANSCRIPT_READY_REASON);
    const s = { status: 'STOPPED', processing: 'IDLE', processingReason: 'TRANSCRIPT_READY' };
    expect(isTranscriptReadyForNote(s)).toBe(true);
    expect(isNoteReady(s)).toBe(false);
    expect(isTranscriptReadyForNote({ ...s, processingReason: 'NOTE_READY' })).toBe(false);
    expect(isTranscriptReadyForNote({ ...s, processing: 'SUMMARIZING' })).toBe(false);
  });
});

describe('ConsultationHandle summary trigger (TASK-1101)', () => {
  it('exposes summaryTrigger from the open response and null when absent', () => {
    expect(build({ summaryTrigger: { mode: 'manual', source: 'system' } }).summaryTrigger).toEqual({ mode: 'manual', source: 'system' });
    expect(build({}).summaryTrigger).toBeNull();
  });

  it('transcriptReady / awaitingSummaryRequest follow the tracked state', () => {
    const ready = build({ processingReason: 'TRANSCRIPT_READY', summaryTrigger: { mode: 'manual', source: 'tenant' } });
    expect(ready.transcriptReady).toBe(true);
    expect(ready.isAwaitingSummaryRequest()).toBe(true);
    const done = build({ processingReason: 'NOTE_READY' });
    expect(done.transcriptReady).toBe(false);
    expect(done.isAwaitingSummaryRequest()).toBe(false);
    expect(build({ status: 'RECORDING', processingReason: 'TRANSCRIPT_READY' }).transcriptReady).toBe(false);
  });

  it('maps 409 CONSULTATION_NOT_STOPPED from generateSummary to a typed error', async () => {
    const h = build({ status: 'RECORDING' }, () =>
      new Response(JSON.stringify({ message: 'not stopped', code: 'CONSULTATION_NOT_STOPPED' }), { status: 409, headers: { 'content-type': 'application/json' } }),
    );
    const error = await h.generateSummary().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect(isConsultationNotStoppedError(error)).toBe(true);
    expect(isConsultationNotStoppedError(new Error('x'))).toBe(false);
  });
});
