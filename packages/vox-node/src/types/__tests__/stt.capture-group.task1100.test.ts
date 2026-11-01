/**
 * TASK-1100 L1 — the vox-node mirror of the capture-group contract: the request/response fields
 * of `POST …/stream/session`, the `clock` client frame, the transcript capture fields, the
 * Option C declaration keys (PB-1) and the shared runtime constants (re-exported from
 * `@arcaai/types`, which the build inlines).
 */
import * as types from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_GROUP_ERROR_CODES,
  SPEAKER_ROLES,
  isClockFrame,
  isSpeakerRole,
  type CreateStreamSessionRequest,
  type SpeakerRole,
  type SttClientMessage,
  type SttClockFrame,
  type SttSpeakerDeclaration,
  type SttTranscriptResult,
  type StreamSessionResponse,
} from '../stt';

const GROUP = '0193a0a0-0000-7000-8000-000000000001';

describe('vox-node capture-group contract (TASK-1100)', () => {
  it('re-exports the shared runtime half unchanged', () => {
    expect(SPEAKER_ROLES).toBe(types.SPEAKER_ROLES);
    expect(isSpeakerRole).toBe(types.isSpeakerRole);
    expect(isClockFrame).toBe(types.isClockFrame);
    expect(CAPTURE_GROUP_ERROR_CODES).toBe(types.CAPTURE_GROUP_ERROR_CODES);
  });

  it('the create request and response carry captureGroupId, micId and speakerRole', () => {
    const request: CreateStreamSessionRequest = { consultationId: 'c-1', captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' };
    const echo: Pick<StreamSessionResponse, 'captureGroupId' | 'micId' | 'speakerRole'> = {
      captureGroupId: request.captureGroupId,
      micId: request.micId,
      speakerRole: request.speakerRole,
    };
    expect(echo).toEqual({ captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' });
  });

  it('the clock frame is a client message', () => {
    const clock: SttClockFrame = { type: 'clock', captureMs: 1_793_012_345_678 };
    const message: SttClientMessage = clock;
    expect(isClockFrame(message)).toBe(true);
  });

  it('a transcript of a grouped session carries the capture fields', () => {
    const role: SpeakerRole = 'PATIENT';
    const t: SttTranscriptResult = {
      type: 'transcript',
      text: 'it hurts here',
      startTime: 1,
      endTime: 2,
      isFinal: true,
      speakerRole: role,
      micId: 'usb-right',
      captureGroupId: GROUP,
      wallStartMs: 1_793_012_346_678,
      wallEndMs: 1_793_012_347_678,
      levelDbfs: -24,
    };
    expect(t.speakerRole).toBe('PATIENT');
  });

  it('setMetadata declares the active speaker with speaker_role beside speaker_label (PB-1)', () => {
    const declaration: SttSpeakerDeclaration = { mic_id: 'usb-left', speaker_role: 'CLINICIAN', speaker_label: 'Dr Rao' };
    expect(Object.keys(declaration)).toEqual(['mic_id', 'speaker_role', 'speaker_label']);
    expect(types.SPEAKER_ROLE_METADATA_KEY in declaration).toBe(true);
    expect(types.SPEAKER_LABEL_METADATA_KEY in declaration).toBe(true);
  });
});
