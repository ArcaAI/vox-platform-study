/**
 * `useConsultation` — TASK-1101 manual summary trigger: TRANSCRIPT_READY, summaryTrigger, canGenerateSummary.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useConsultation } from '../useConsultation';
import { isConsultationNotStoppedError } from '../../core/summary-trigger';
import { AgenticError } from '../../types/common';

const apiClient = {
  get: vi.fn(),
  post: vi.fn(),
  postWithHeaders: vi.fn(),
  postFormData: vi.fn(),
};

const streamingManager = {
  getSessionId: vi.fn<() => string | null>(() => 'stt-sess-1'),
  pauseCapture: vi.fn(),
  resumeCapture: vi.fn(),
};

const pluginManager = {
  getTranscriptionPipeline: () => ({ getStreamingSessionManager: () => streamingManager }),
};

vi.mock('../../store', () => ({
  useAgenticStore: () => ({ apiClient, logger: undefined, pluginManager }),
}));

const session = {
  consultation: { id: 'c1', status: 'OPEN', version: 4 } as Record<string, unknown> | null,
  error: null,
  open: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
  addContext: vi.fn(),
};
const audio = {
  isCapturing: false,
  level: 0,
  transcriptSegments: [] as unknown[],
  error: null,
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
};
const summary = { generateSummaryAsync: vi.fn(async () => ({ jobId: 'j1' })) };

vi.mock('../useArcaSession', () => ({ useArcaSession: () => session }));
vi.mock('../useArcaAudio', () => ({ useArcaAudio: () => audio }));
vi.mock('../useArcaSummary', () => ({ useArcaSummary: () => summary }));


beforeEach(() => {
  vi.clearAllMocks();
});

const row = (over: Record<string, unknown>) => {
  session.consultation = { id: 'c1', version: 4, ...over };
  return renderHook(() => useConsultation()).result.current;
};

describe('useConsultation summary trigger (TASK-1101)', () => {
  it('surfaces summaryTrigger from the row, null when absent', () => {
    expect(row({ status: 'STOPPED', summaryTrigger: { mode: 'manual', source: 'system' } }).summaryTrigger).toEqual({ mode: 'manual', source: 'system' });
    expect(row({ status: 'STOPPED' }).summaryTrigger).toBeNull();
  });

  it('transcriptReady is STOPPED + IDLE + TRANSCRIPT_READY and noteReady stays false', () => {
    const r = row({ status: 'STOPPED', processing: 'IDLE', processingReason: 'TRANSCRIPT_READY' });
    expect(r.transcriptReady).toBe(true);
    expect(r.noteReady).toBe(false);
    expect(r.canGenerateSummary).toBe(true);
    expect(row({ status: 'STOPPED', processing: 'IDLE', processingReason: 'NOTE_READY' }).transcriptReady).toBe(false);
  });

  it.each([
    ['STOPPED', 'IDLE', true],
    ['STOPPED', 'AWAITING_REVIEW', true],
    ['STOPPED', 'FAILED', true],
    ['STOPPED', 'SUMMARIZING', false],
    ['STOPPED', 'FINALIZING_TRANSCRIPT', false],
    ['RECORDING', 'IDLE', false],
    ['PAUSED', 'IDLE', false],
    ['OPEN', 'IDLE', false],
    ['APPROVED', 'IDLE', false],
  ])('canGenerateSummary for %s + %s is %s', (status, processing, expected) => {
    expect(row({ status, processing }).canGenerateSummary).toBe(expected);
  });

  it('isConsultationNotStoppedError recognises the typed 409', () => {
    const e = new AgenticError('VALIDATION_ERROR' as never, 'm', { context: { status: 409, code: 'CONSULTATION_NOT_STOPPED' } });
    expect(isConsultationNotStoppedError(e)).toBe(true);
    expect(isConsultationNotStoppedError(new AgenticError('VALIDATION_ERROR' as never, 'm', { context: { status: 409, code: 'OTHER' } }))).toBe(false);
    expect(isConsultationNotStoppedError(new Error('x'))).toBe(false);
  });
});
