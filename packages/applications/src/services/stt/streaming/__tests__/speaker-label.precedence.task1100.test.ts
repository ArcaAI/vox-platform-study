/**
 * TASK-1100 AC-5 / PB-1 / PB-3 — speaker precedence on every path:
 * declared `speakerRole` (as its tenant display label) → declared `metadata.speaker_label` → diarizer label → none.
 * Not gated by a capture group: an ungrouped session with a declaration and a diarizer label changes too.
 */
import { describe, expect, it } from 'vitest';
import { declaredSpeakerRole, resolveSpeakerAttribution } from '../speaker-label';

const TENANT_LABELS = { CLINICIAN: 'Dr (ml)', PATIENT: 'Rogi', ATTENDANT: 'Nurse', OTHER: 'Someone' } as const;

describe('declaredSpeakerRole — setMetadata({ speaker_role })', () => {
  it('reads a valid SpeakerRole', () => {
    expect(declaredSpeakerRole({ speaker_role: 'ATTENDANT' })).toBe('ATTENDANT');
  });

  it('ignores an unknown, lower-case or non-string role (never fatal)', () => {
    expect(declaredSpeakerRole({ speaker_role: 'NURSE' })).toBeUndefined();
    expect(declaredSpeakerRole({ speaker_role: 'clinician' })).toBeUndefined();
    expect(declaredSpeakerRole({ speaker_role: 7 })).toBeUndefined();
    expect(declaredSpeakerRole(undefined)).toBeUndefined();
  });
});

describe('resolveSpeakerAttribution — AC-5 order', () => {
  it('a declared metadata label beats the diarizer’s anonymous "Speaker N"', () => {
    expect(resolveSpeakerAttribution({ metadata: { mic_id: 'm0', speaker_label: 'Doctor' }, diarizerLabel: 'Speaker 1' })).toEqual({
      speakerLabel: 'Doctor',
    });
  });

  it('a declared metadata role beats a declared label and the diarizer, shown as the default display label', () => {
    expect(resolveSpeakerAttribution({ metadata: { speaker_role: 'PATIENT', speaker_label: 'Mic B' }, diarizerLabel: 'Speaker 0' })).toEqual({
      speakerLabel: 'Patient',
      speakerRole: 'PATIENT',
    });
  });

  it('a member session’s declared role applies when the metadata names none', () => {
    expect(resolveSpeakerAttribution({ sessionRole: 'ATTENDANT', diarizerLabel: 'Speaker 0' })).toEqual({
      speakerLabel: 'Attendant',
      speakerRole: 'ATTENDANT',
    });
  });

  it('the display text comes from the tenant labels (consultation.speakerRoles.displayLabels)', () => {
    expect(resolveSpeakerAttribution({ sessionRole: 'CLINICIAN', displayLabels: TENANT_LABELS })).toEqual({
      speakerLabel: 'Dr (ml)',
      speakerRole: 'CLINICIAN',
    });
  });

  it('an unknown declared role is ignored: the declared label, then the diarizer, still apply', () => {
    expect(resolveSpeakerAttribution({ metadata: { speaker_role: 'NURSE', speaker_label: 'Mic A' }, diarizerLabel: 'Speaker 1' })).toEqual({
      speakerLabel: 'Mic A',
    });
    expect(resolveSpeakerAttribution({ metadata: { speaker_role: 'NURSE' }, diarizerLabel: 'Speaker 1' })).toEqual({ speakerLabel: 'Speaker 1' });
  });

  it('a blank or non-string declared label is no declaration', () => {
    expect(resolveSpeakerAttribution({ metadata: { speaker_label: '  ' }, diarizerLabel: 'Speaker 1' })).toEqual({ speakerLabel: 'Speaker 1' });
    expect(resolveSpeakerAttribution({ metadata: { speaker_label: { x: 1 } } })).toEqual({});
  });

  it('nothing declared and no diarizer → none', () => {
    expect(resolveSpeakerAttribution({})).toEqual({});
  });
});
