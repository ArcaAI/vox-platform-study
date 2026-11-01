/**
 * `useConsultation` — TASK-1105 exclusive capture lock / stop is final.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useConsultation } from '../useConsultation';
import { isCaptureHeldError, isStopFinalError, isCaptureTakenOverClose } from '../../core/capture-lock';
import { AgenticError } from '../../types/common';

const apiClient = { get: vi.fn(), post: vi.fn(), postWithHeaders: vi.fn(), postFormData: vi.fn() };
const streamingManager = { getSessionId: vi.fn<() => string | null>(() => 'stt-sess-1'), pauseCapture: vi.fn(), resumeCapture: vi.fn() };
const pluginManager = { getTranscriptionPipeline: () => ({ getStreamingSessionManager: () => streamingManager }) };

vi.mock('../../store', () => ({ useAgenticStore: () => ({ apiClient, logger: undefined, pluginManager }) }));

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
  sttConnectionState: 'connected' as string,
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
};
const summary = { generateSummaryAsync: vi.fn(async () => ({ jobId: 'j1' })) };

vi.mock('../useArcaSession', () => ({ useArcaSession: () => session }));
vi.mock('../useArcaAudio', () => ({ useArcaAudio: () => audio }));
vi.mock('../useArcaSummary', () => ({ useArcaSummary: () => summary }));

const HOLDER = { heldSince: 't', leaseExpiresAt: 't2', credentialClass: 'jwt', heldByCaller: false, status: 'RECORDING' };
const held = (code: string) => new AgenticError('API_ERROR' as never, 'held', { context: { status: 409, code, holder: HOLDER } });

beforeEach(() => {
  vi.clearAllMocks();
  session.consultation = { id: 'c1', status: 'OPEN', version: 4 };
  audio.sttConnectionState = 'connected';
});

describe('useConsultation capture lock (TASK-1105)', () => {
  it('canStart is true when nothing is reported, false when held by someone else, true when held by the caller', () => {
    expect(renderHook(() => useConsultation()).result.current.canStart).toBe(true);
    session.consultation = { id: 'c1', status: 'RECORDING', version: 4, capture: { held: true, heldByCaller: false } };
    const other = renderHook(() => useConsultation()).result.current;
    expect(other.captureHeld).toBe(true);
    expect(other.heldByCaller).toBe(false);
    expect(other.canStart).toBe(false);
    session.consultation = { id: 'c1', status: 'RECORDING', version: 4, capture: { held: true, heldByCaller: true } };
    expect(renderHook(() => useConsultation()).result.current.canStart).toBe(true);
  });

  it('start({ takeover: true }) sends takeover in the start body', async () => {
    apiClient.postWithHeaders.mockResolvedValue({ status: 'RECORDING', processing: 'IDLE', version: 5 });
    const { result } = renderHook(() => useConsultation());
    await act(async () => {
      await result.current.start({ takeover: true } as never);
    });
    expect(apiClient.postWithHeaders.mock.calls[0]![1]).toEqual({ sessionId: 'stt-sess-1', takeover: true });
  });

  it('a CAPTURE_HELD refusal stops the audio it opened, marks the capture held and rethrows', async () => {
    apiClient.postWithHeaders.mockRejectedValue(held('CONSULTATION_CAPTURE_HELD'));
    const { result } = renderHook(() => useConsultation());
    let error: unknown;
    await act(async () => {
      error = await result.current.start().catch((e: unknown) => e);
    });
    expect(isCaptureHeldError(error)).toBe(true);
    expect(audio.stop).toHaveBeenCalled();
    expect(result.current.captureHeld).toBe(true);
    expect(result.current.captureHolder).toEqual(HOLDER);
    expect(result.current.canStart).toBe(false);
  });

  it('a STOP_FINAL refusal stops the audio and is recognised', async () => {
    apiClient.postWithHeaders.mockRejectedValue(held('CONSULTATION_STOP_FINAL'));
    const { result } = renderHook(() => useConsultation());
    let error: unknown;
    await act(async () => {
      error = await result.current.start().catch((e: unknown) => e);
    });
    expect(isStopFinalError(error)).toBe(true);
    expect(isCaptureHeldError(error)).toBe(false);
    expect(audio.stop).toHaveBeenCalled();
  });

  it('applyLifecycleEvent follows capture_taken_over and capture_released', () => {
    const { result } = renderHook(() => useConsultation());
    const base = { consultationId: 'c1', status: 'RECORDING', processing: 'IDLE', version: 6, at: 't' } as never;
    act(() => result.current.applyLifecycleEvent({ ...(base as object), type: 'capture_taken_over', seq: 1, captureHeld: true } as never));
    expect(result.current.captureHeld).toBe(true);
    expect(result.current.captureTakenOver).toBe(true);
    act(() => result.current.applyLifecycleEvent({ ...(base as object), type: 'capture_released', seq: 2, captureHeld: false } as never));
    expect(result.current.captureHeld).toBe(false);
    expect(result.current.canStart).toBe(true);
  });

  it('a 4409 takeover close on the STT socket sets captureTakenOver (no reconnect state needed)', () => {
    expect(renderHook(() => useConsultation()).result.current.captureTakenOver).toBe(false);
    audio.sttConnectionState = 'taken_over';
    expect(renderHook(() => useConsultation()).result.current.captureTakenOver).toBe(true);
  });

  it('isCaptureTakenOverClose recognises 4409 CAPTURE_TAKEN_OVER only', () => {
    expect(isCaptureTakenOverClose(4409, 'CAPTURE_TAKEN_OVER')).toBe(true);
    expect(isCaptureTakenOverClose(4409, 'SUPERSEDED')).toBe(false);
    expect(isCaptureTakenOverClose(1000, 'CAPTURE_TAKEN_OVER')).toBe(false);
  });
});
