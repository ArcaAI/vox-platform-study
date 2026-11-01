/**
 * TASK-1100 L1 — the streaming DTO module carries the capture-group contract to `apps/api`
 * (which reaches `@arcaai/types` only through `@arcaai/applications`): the runtime constants are
 * re-exported, and the echo / transcript / client-frame shapes carry the frozen field names.
 */
import * as types from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_GROUP_ERROR_CODES,
  CAPTURE_GROUP_MAX_MICROPHONES_CEILING,
  MIC_ID_PATTERN,
  SPEAKER_ROLES,
  isClockFrame,
  isSpeakerRole,
  type StreamSessionEcho,
  type StreamingClientMessage,
  type StreamingClockMessage,
  type StreamingTranscriptMessage,
} from '../dto/streaming-session.dto';
import * as applications from '../../../../index';

describe('TASK-1100 — streaming DTO capture-group contract', () => {
  it('re-exports the @arcaai/types runtime half unchanged', () => {
    expect(SPEAKER_ROLES).toBe(types.SPEAKER_ROLES);
    expect(isSpeakerRole).toBe(types.isSpeakerRole);
    expect(isClockFrame).toBe(types.isClockFrame);
    expect(MIC_ID_PATTERN).toBe(types.MIC_ID_PATTERN);
    expect(CAPTURE_GROUP_ERROR_CODES).toBe(types.CAPTURE_GROUP_ERROR_CODES);
    expect(CAPTURE_GROUP_MAX_MICROPHONES_CEILING).toBe(4);
  });

  it('reaches the package root, so apps/api imports it from @arcaai/applications', () => {
    expect(applications.SPEAKER_ROLES).toBe(types.SPEAKER_ROLES);
    expect(applications.CAPTURE_GROUP_ERROR_CODES).toBe(types.CAPTURE_GROUP_ERROR_CODES);
  });

  it('the echo, transcript and clock frame carry the frozen fields', () => {
    const echo: StreamSessionEcho = {
      captureGroupId: '0193a0a0-0000-7000-8000-000000000001',
      micId: 'usb-left',
      speakerRole: 'CLINICIAN',
      wallClock: (startTime, endTime) => ({ wallStartMs: 1000 + startTime * 1000, wallEndMs: 1000 + endTime * 1000 }),
    };
    expect(echo.wallClock?.(1, 2)).toEqual({ wallStartMs: 2000, wallEndMs: 3000 });

    const transcript: StreamingTranscriptMessage = {
      type: 'transcript',
      text: 'hello',
      startTime: 1,
      endTime: 2,
      isFinal: true,
      speakerRole: 'CLINICIAN',
      micId: 'usb-left',
      captureGroupId: echo.captureGroupId,
      wallStartMs: 2000,
      wallEndMs: 3000,
      levelDbfs: -21.5,
    };
    expect(transcript.speakerRole).toBe('CLINICIAN');

    const clock: StreamingClockMessage = { type: 'clock', captureMs: 1_793_012_345_678 };
    const frame: StreamingClientMessage = clock;
    expect(isClockFrame(frame)).toBe(true);
  });
});
