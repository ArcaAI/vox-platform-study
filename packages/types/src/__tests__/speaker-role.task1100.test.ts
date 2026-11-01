/**
 * TASK-1100 L1 — the frozen multi-mic capture-group contract: the speaker-role protocol enum
 * (OD-3), the mic-id grammar, the declaration keys `setMetadata` reads (PB-1), the in-band clock
 * frame (OD-6) and the error codes. Types and constants only.
 */
import { describe, expect, it } from 'vitest';

import {
  CAPTURE_GROUP_ERROR_CODES,
  CAPTURE_GROUP_MAX_MICROPHONES_CEILING,
  MIC_ID_MAX_LENGTH,
  MIC_ID_PATTERN,
  SPEAKER_LABEL_METADATA_KEY,
  SPEAKER_ROLES,
  SPEAKER_ROLE_METADATA_KEY,
  isClockFrame,
  isSpeakerRole,
  type CaptureGroupStartEcho,
  type CaptureMember,
  type CaptureTranscriptFields,
  type ClockMark,
  type SpeakerRole,
  type SttClockFrame,
} from '../speaker-role.js';
import * as barrel from '../index.js';

describe('SpeakerRole (OD-3)', () => {
  it('is exactly CLINICIAN | PATIENT | ATTENDANT | OTHER, in that order', () => {
    expect(SPEAKER_ROLES).toEqual(['CLINICIAN', 'PATIENT', 'ATTENDANT', 'OTHER']);
  });

  it('isSpeakerRole accepts only the four upper-case values', () => {
    for (const role of SPEAKER_ROLES) expect(isSpeakerRole(role)).toBe(true);
    for (const bad of ['clinician', 'DOCTOR', 'NURSE', 'Patient', '', null, undefined, 1, {}]) {
      expect(isSpeakerRole(bad)).toBe(false);
    }
  });

  it('a nurse is an ATTENDANT, never a CLINICIAN: there is no NURSE role', () => {
    expect(SPEAKER_ROLES).not.toContain('NURSE');
    const nurse: SpeakerRole = 'ATTENDANT';
    expect(nurse).not.toBe('CLINICIAN');
  });
});

describe('mic id grammar', () => {
  it('accepts 1..64 chars of [A-Za-z0-9._-]', () => {
    for (const ok of ['usb-left', 'mic_2', 'a', 'Mic.1', 'x'.repeat(MIC_ID_MAX_LENGTH)]) {
      expect(MIC_ID_PATTERN.test(ok)).toBe(true);
    }
  });

  it('refuses empty, over-long, spaces, slashes and other punctuation', () => {
    expect(MIC_ID_MAX_LENGTH).toBe(64);
    // W3 review — must START with a letter or digit, so `.` / `..` (path-shaped ids) are refused.
    for (const bad of ['', 'x'.repeat(MIC_ID_MAX_LENGTH + 1), 'usb left', 'a/b', 'mic:1', 'mic\n', 'ä', '.', '..', '.hidden', '-mic', '_mic']) {
      expect(MIC_ID_PATTERN.test(bad)).toBe(false);
    }
  });
});

describe('group size ceiling', () => {
  it('is 4 — the hard bound behind stt.captureGroup.maxMicrophones and the sessionIds array', () => {
    expect(CAPTURE_GROUP_MAX_MICROPHONES_CEILING).toBe(4);
  });
});

describe('Option C declaration keys (PB-1)', () => {
  it('setMetadata declares speaker_role beside speaker_label', () => {
    expect(SPEAKER_ROLE_METADATA_KEY).toBe('speaker_role');
    expect(SPEAKER_LABEL_METADATA_KEY).toBe('speaker_label');
  });
});

describe('clock frame (OD-6)', () => {
  it('isClockFrame accepts { type: "clock", captureMs: <finite epoch ms> }', () => {
    const frame: SttClockFrame = { type: 'clock', captureMs: 1_793_012_345_678 };
    expect(isClockFrame(frame)).toBe(true);
  });

  it('isClockFrame refuses another type, a missing / non-finite / non-number captureMs and non-objects', () => {
    for (const bad of [
      { type: 'metadata', captureMs: 1 },
      { type: 'clock' },
      { type: 'clock', captureMs: '1793012345678' },
      { type: 'clock', captureMs: Number.NaN },
      { type: 'clock', captureMs: Number.POSITIVE_INFINITY },
      null,
      'clock',
      [],
    ]) {
      expect(isClockFrame(bad)).toBe(false);
    }
  });

  it('a mark records where the audio was and what the wall clock said, and who said it', () => {
    const client: ClockMark = { audioSec: 0, wallMs: 1_793_012_345_678, source: 'client' };
    const gateway: ClockMark = { audioSec: 12.5, wallMs: 1_793_012_358_178, source: 'gateway' };
    expect([client.source, gateway.source]).toEqual(['client', 'gateway']);
  });
});

describe('error codes', () => {
  it('names the four new codes verbatim', () => {
    expect(CAPTURE_GROUP_ERROR_CODES).toEqual({
      START_SESSION_TARGET_CONFLICT: 'START_SESSION_TARGET_CONFLICT',
      CAPTURE_GROUP_INVALID: 'CAPTURE_GROUP_INVALID',
      CAPTURE_GROUP_TOO_LARGE: 'CAPTURE_GROUP_TOO_LARGE',
      CLOCK_INVALID: 'CLOCK_INVALID',
    });
  });
});

describe('shapes (compile-time contract)', () => {
  it('CaptureMember, the transcript fields and the start echo carry the frozen field names', () => {
    const member: CaptureMember = { captureGroupId: '0193a0a0-0000-7000-8000-000000000001', micId: 'usb-left', speakerRole: 'CLINICIAN' };
    const fields: CaptureTranscriptFields = {
      speakerRole: 'PATIENT',
      micId: 'usb-right',
      captureGroupId: member.captureGroupId,
      wallStartMs: 1,
      wallEndMs: 2,
      levelDbfs: -23.5,
    };
    const echo: CaptureGroupStartEcho = { sessionIds: ['s-doc', 's-pat'], captureGroupId: member.captureGroupId };
    expect(Object.keys(fields).sort()).toEqual(['captureGroupId', 'levelDbfs', 'micId', 'speakerRole', 'wallEndMs', 'wallStartMs']);
    expect(echo.sessionIds).toHaveLength(2);
  });
});

describe('barrel', () => {
  it('re-exports the runtime half from the package root', () => {
    expect(barrel.SPEAKER_ROLES).toBe(SPEAKER_ROLES);
    expect(barrel.isSpeakerRole).toBe(isSpeakerRole);
    expect(barrel.isClockFrame).toBe(isClockFrame);
    expect(barrel.MIC_ID_PATTERN).toBe(MIC_ID_PATTERN);
    expect(barrel.CAPTURE_GROUP_ERROR_CODES).toBe(CAPTURE_GROUP_ERROR_CODES);
  });
});
