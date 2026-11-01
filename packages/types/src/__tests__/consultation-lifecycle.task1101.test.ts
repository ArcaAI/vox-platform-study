import { describe, expect, it } from 'vitest';

import {
  TRANSCRIPT_READY_REASON,
  isNoteReady,
  isTranscriptReadyForNote,
  normalizeLegacyConsultationStatus,
} from '../consultation-lifecycle.js';

describe('TRANSCRIPT_READY vocabulary (TASK-1101)', () => {
  it('names the reason', () => {
    expect(TRANSCRIPT_READY_REASON).toBe('TRANSCRIPT_READY');
  });

  it('isTranscriptReadyForNote is true only for STOPPED + IDLE + TRANSCRIPT_READY', () => {
    expect(isTranscriptReadyForNote({ status: 'STOPPED', processing: 'IDLE', processingReason: 'TRANSCRIPT_READY' })).toBe(true);
    expect(isTranscriptReadyForNote({ status: 'STOPPED', processing: 'IDLE', processingReason: 'NOTE_READY' })).toBe(false);
    expect(isTranscriptReadyForNote({ status: 'STOPPED', processing: 'IDLE' })).toBe(false);
    expect(isTranscriptReadyForNote({ status: 'STOPPED', processing: 'SUMMARIZING', processingReason: 'TRANSCRIPT_READY' })).toBe(false);
    expect(isTranscriptReadyForNote({ status: 'RECORDING', processing: 'IDLE', processingReason: 'TRANSCRIPT_READY' })).toBe(false);
    expect(isTranscriptReadyForNote({ status: 'APPROVED', processing: 'IDLE', processingReason: 'TRANSCRIPT_READY' })).toBe(false);
  });

  it('isNoteReady stays false for TRANSCRIPT_READY', () => {
    expect(isNoteReady({ status: 'STOPPED', processing: 'IDLE', processingReason: TRANSCRIPT_READY_REASON })).toBe(false);
  });

  it('the legacy projection map has no TRANSCRIPT_READY entry (DRAINING stays the legacy spelling)', () => {
    expect(normalizeLegacyConsultationStatus('DRAINING')).toEqual({ status: 'STOPPED', processing: 'FINALIZING_TRANSCRIPT' });
  });
});
