/**
 * TASK-1100 W3 review — the capture-group contract is reachable from the PACKAGE ROOT, not only from
 * `src/types/stt.ts`. An integrator imports `@arcaai/vox-node`; a symbol missing from the root barrel
 * is a symbol that does not exist for them.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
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
  type CaptureGroupErrorCode,
  type CaptureGroupStartEcho,
  type CaptureMember,
  type CaptureTranscriptFields,
  type ContextKindDeclaration,
  type SpeakerRole,
  type SttClockFrame,
  type SttSpeakerDeclaration,
} from '../index';

describe('TASK-1100 — capture-group symbols on the package root', () => {
  it('exports the runtime values', () => {
    expect(SPEAKER_ROLES).toEqual(['CLINICIAN', 'PATIENT', 'ATTENDANT', 'OTHER']);
    expect(isSpeakerRole('PATIENT')).toBe(true);
    expect(isSpeakerRole('NURSE')).toBe(false);
    expect(isClockFrame({ type: 'clock', captureMs: 1_730_000_000_000 })).toBe(true);
    expect(isClockFrame({ type: 'clock' })).toBe(false);
    expect(Object.keys(CAPTURE_GROUP_ERROR_CODES).length).toBeGreaterThan(0);
    expect(CAPTURE_GROUP_MAX_MICROPHONES_CEILING).toBe(4);
    expect(MIC_ID_MAX_LENGTH).toBeGreaterThan(0);
    expect(MIC_ID_PATTERN).toBeInstanceOf(RegExp);
    expect(typeof SPEAKER_ROLE_METADATA_KEY).toBe('string');
    expect(typeof SPEAKER_LABEL_METADATA_KEY).toBe('string');
  });

  it('exports the types', () => {
    expectTypeOf<SpeakerRole>().toEqualTypeOf<'CLINICIAN' | 'PATIENT' | 'ATTENDANT' | 'OTHER'>();
    expectTypeOf<SttSpeakerDeclaration['speaker_role']>().toEqualTypeOf<SpeakerRole | undefined>();
    expectTypeOf<SttClockFrame['type']>().toEqualTypeOf<'clock'>();
    expectTypeOf<CaptureMember>().not.toBeAny();
    expectTypeOf<CaptureGroupStartEcho>().not.toBeAny();
    expectTypeOf<CaptureTranscriptFields>().not.toBeAny();
    expectTypeOf<CaptureGroupErrorCode>().not.toBeAny();
  });
});

describe('TASK-1115 — userIdentity name fields on the context-kind declaration', () => {
  it('accepts optional firstNameField / lastNameField', () => {
    const kind: Pick<ContextKindDeclaration, 'userIdentity'> = {
      userIdentity: { field: 'consultant_id', firstNameField: 'consultant_first_name', lastNameField: 'consultant_last_name' },
    };
    expect(kind.userIdentity?.firstNameField).toBe('consultant_first_name');
    expectTypeOf<NonNullable<ContextKindDeclaration['userIdentity']>>().toEqualTypeOf<{
      field: string;
      firstNameField?: string;
      lastNameField?: string;
    }>();
  });
});

describe('TASK-1100 — capture-group SDK types are public from the package root', () => {
  it('exports CaptureGroup and CaptureGroupMemberInput', async () => {
    const root = await import('../index.js');
    type Group = import('../index.js').CaptureGroup;
    type Member = import('../index.js').CaptureGroupMemberInput;
    const member: Member = { micId: 'mic-a', speakerRole: 'CLINICIAN' };
    const group: Pick<Group, 'captureGroupId'> = { captureGroupId: 'g' };
    expect(member.micId).toBe('mic-a');
    expect(group.captureGroupId).toBe('g');
    expect(root).toBeDefined();
  });
});
