/**
 * TASK-1100 L1 — the four capture-group settings (README Design §6): registered under frozen keys,
 * at the frozen scope, defaults and validators, all `open-to-default`, resolved tenant → SYSTEM
 * (rule 00) — and `stt.clock.maxSkewMs` platform-only.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { EffectiveSettingsService } from '../effective-settings.service';
import { TenantSettingsService } from '../tenant-settings.service';
import {
  CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT,
  CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY,
  CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT,
  CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY,
  STT_CAPTURE_GROUP_MAX_MICROPHONES_DEFAULT,
  STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY,
  STT_CAPTURE_GROUP_SETTINGS,
  STT_CLOCK_MAX_SKEW_MS_DEFAULT,
  STT_CLOCK_MAX_SKEW_MS_KEY,
  resolveCrossMicDedupPolicy,
  resolveSpeakerRoleDisplayLabels,
} from '../descriptors/stt-capture-group.descriptors';
import * as barrel from '../index';

const problem = (key: string, value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow(key).validate?.(value);

describe('TASK-1100 — capture-group settings descriptors', () => {
  it('registers exactly the four frozen keys', () => {
    expect(STT_CAPTURE_GROUP_SETTINGS.map((d) => d.key)).toEqual([
      'stt.captureGroup.maxMicrophones',
      'consultation.speakerRoles.displayLabels',
      'consultation.transcript.crossMicDedup',
      'stt.clock.maxSkewMs',
    ]);
    for (const d of STT_CAPTURE_GROUP_SETTINGS) {
      expect(HOPE_SETTINGS_REGISTRY.get(d.key), d.key).toBe(d);
      expect(d).toMatchObject({ tier: 'global-kv', failMode: 'open-to-default', editableBy: 'GlobalSetting', sensitivity: 'internal' });
      expect(d.consumedBy, `${d.key} is gateway-read, never on the pull route`).toBeUndefined();
    }
  });

  it('three keys are tenant-scoped; the clock skew bound is platform-only', () => {
    for (const key of [
      STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY,
      CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY,
      CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY,
    ]) {
      const d = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
      expect(d.maxScope, key).toBe('tenant');
      expect(d.globalOnly, key).not.toBe(true);
    }
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLOCK_MAX_SKEW_MS_KEY)).toMatchObject({ maxScope: 'system', globalOnly: true, dataType: 'number' });
  });

  describe('stt.captureGroup.maxMicrophones', () => {
    it('defaults to 3', () => {
      expect(STT_CAPTURE_GROUP_MAX_MICROPHONES_DEFAULT).toBe(3);
      expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY)).toMatchObject({ dataType: 'number', default: 3 });
    });
    it('accepts whole numbers 1..4 only', () => {
      for (const ok of [1, 2, 3, 4]) expect(problem(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, ok)).toBeUndefined();
      for (const bad of [0, 5, 2.5, -1, '3', null]) expect(problem(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, bad)).toEqual(expect.any(String));
    });
  });

  describe('consultation.speakerRoles.displayLabels (OD-3, PB-2)', () => {
    it('defaults to Doctor / Patient / Attendant / Speaker', () => {
      expect(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT).toEqual({
        CLINICIAN: 'Doctor',
        PATIENT: 'Patient',
        ATTENDANT: 'Attendant',
        OTHER: 'Speaker',
      });
      expect(HOPE_SETTINGS_REGISTRY.getOrThrow(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY)).toMatchObject({
        dataType: 'json',
        default: CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT,
      });
    });
    it('accepts a full map of 1..32-char labels (a tenant may call the ATTENDANT "Nurse")', () => {
      expect(
        problem(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { CLINICIAN: 'Dr', PATIENT: 'Pt', ATTENDANT: 'Nurse', OTHER: 'x'.repeat(32) }),
      ).toBeUndefined();
    });
    it('refuses a missing role, an unknown role, a blank or over-long label, and non-objects', () => {
      const base = { ...CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT };
      const { OTHER: _drop, ...missing } = base;
      for (const bad of [
        missing,
        { ...base, NURSE: 'Nurse' },
        { ...base, PATIENT: '' },
        { ...base, PATIENT: '   ' },
        { ...base, PATIENT: 'x'.repeat(33) },
        { ...base, PATIENT: 7 },
        null,
        [],
        'Doctor',
      ]) {
        expect(problem(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, bad), JSON.stringify(bad)).toEqual(expect.any(String));
      }
    });
    it('W3 — refuses markup, control, bidi and invisible characters, and a label with no letter or digit', () => {
      const base = { ...CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT };
      for (const label of [
        '<b>Nurse</b>',
        'Nurse>',
        'Nur\nse',
        'Nur\tse',
        'Nurse\u0000',
        'Nur\u202ese',
        'Nur\u2066se',
        'Nur\u200bse',
        'Nur\u00adse',
        'Nur\u3164se',
        'Nur\u{e0041}se',
        'Nur\ufe0fse',
        '\u200d',
        '--',
      ]) {
        expect(problem(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { ...base, ATTENDANT: label }), JSON.stringify(label)).toEqual(
          expect.any(String),
        );
        expect(resolveSpeakerRoleDisplayLabels({ ...base, ATTENDANT: label }).ATTENDANT).toBe('Attendant');
      }
    });
    it('W3 — still accepts non-Latin labels, including Malayalam with ZWJ', () => {
      const base = { ...CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT };
      for (const label of ['Infirmière', '\u0d28\u0d34\u0d4d\u200d\u0d38\u0d4d', 'Dr. (on call)']) {
        expect(problem(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { ...base, ATTENDANT: label }), JSON.stringify(label)).toBeUndefined();
      }
    });
    it('resolveSpeakerRoleDisplayLabels serves the default for anything invalid (open-to-default)', () => {
      const custom = { CLINICIAN: 'Dr', PATIENT: 'Pt', ATTENDANT: 'Nurse', OTHER: 'Other' };
      expect(resolveSpeakerRoleDisplayLabels(custom)).toEqual(custom);
      expect(resolveSpeakerRoleDisplayLabels({ CLINICIAN: 'Dr' })).toEqual(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT);
      expect(resolveSpeakerRoleDisplayLabels(undefined)).toEqual(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT);
      expect(resolveSpeakerRoleDisplayLabels(undefined)).not.toBe(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT);
    });
  });

  describe('consultation.transcript.crossMicDedup', () => {
    it('defaults to enabled, overlap 0.6, similarity 0.8', () => {
      expect(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT).toEqual({ enabled: true, overlapRatio: 0.6, similarity: 0.8 });
      expect(HOPE_SETTINGS_REGISTRY.getOrThrow(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY)).toMatchObject({ dataType: 'json' });
    });
    it('accepts ratios in (0, 1] and a boolean enabled', () => {
      expect(problem(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY, { enabled: false, overlapRatio: 1, similarity: 0.01 })).toBeUndefined();
    });
    it('refuses 0, > 1, non-numbers, a non-boolean enabled and non-objects', () => {
      const base = { ...CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT };
      for (const bad of [
        { ...base, overlapRatio: 0 },
        { ...base, similarity: 1.01 },
        { ...base, similarity: '0.8' },
        { ...base, enabled: 'yes' },
        { enabled: true, overlapRatio: 0.6 },
        null,
        [],
      ]) {
        expect(problem(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY, bad), JSON.stringify(bad)).toEqual(expect.any(String));
      }
    });
    it('resolveCrossMicDedupPolicy serves the default for anything invalid', () => {
      expect(resolveCrossMicDedupPolicy({ enabled: false, overlapRatio: 0.5, similarity: 0.9 })).toEqual({
        enabled: false,
        overlapRatio: 0.5,
        similarity: 0.9,
      });
      expect(resolveCrossMicDedupPolicy({ enabled: false })).toEqual(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT);
    });
  });

  describe('stt.clock.maxSkewMs (OD-6)', () => {
    it('defaults to 120000 and accepts whole ms 1000..600000 only', () => {
      expect(STT_CLOCK_MAX_SKEW_MS_DEFAULT).toBe(120_000);
      expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLOCK_MAX_SKEW_MS_KEY).default).toBe(120_000);
      for (const ok of [1000, 120_000, 600_000]) expect(problem(STT_CLOCK_MAX_SKEW_MS_KEY, ok)).toBeUndefined();
      for (const bad of [999, 600_001, 1500.5, '120000']) expect(problem(STT_CLOCK_MAX_SKEW_MS_KEY, bad)).toEqual(expect.any(String));
    });
  });

  describe('resolution (tenant → SYSTEM → code default)', () => {
    const CTX = { tenantId: 'tnt-1', departmentId: null, doctorId: null };
    const svc = (platform: Record<string, unknown>, tenant: Record<string, Record<string, unknown>>) =>
      new EffectiveSettingsService(
        new TenantSettingsService({
          getValueFromCache: (key: string) => (key in platform ? platform[key] : null),
          getTenantValueFromCache: (tenantId: string, key: string) => tenant[tenantId]?.[key] ?? null,
        } as any),
      );

    it('a tenant label map wins for that tenant; another tenant gets the platform row; none gets the code default', async () => {
      const platform = { CLINICIAN: 'Physician', PATIENT: 'Patient', ATTENDANT: 'Attendant', OTHER: 'Speaker' };
      const mine = { CLINICIAN: 'Doctor', PATIENT: 'Patient', ATTENDANT: 'Nurse', OTHER: 'Speaker' };
      const s = svc(
        { [CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY]: platform },
        { 'tnt-1': { [CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY]: mine } },
      );
      await expect(s.resolveEffective(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, CTX)).resolves.toMatchObject({
        value: mine,
        sourceScope: 'tenant',
      });
      await expect(s.resolveEffective(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { ...CTX, tenantId: 'tnt-2' })).resolves.toMatchObject({
        value: platform,
        sourceScope: 'system',
      });
      await expect(svc({}, {}).resolveEffective(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, CTX)).resolves.toMatchObject({
        value: CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT,
        sourceScope: 'code-default',
      });
    });

    it('maxMicrophones resolves tenant → SYSTEM like the label map', async () => {
      const s = svc({ [STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY]: 2 }, { 'tnt-1': { [STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY]: 4 } });
      await expect(s.resolveEffective(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, CTX)).resolves.toMatchObject({ value: 4, sourceScope: 'tenant' });
      await expect(s.resolveEffective(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, { ...CTX, tenantId: 'tnt-2' })).resolves.toMatchObject({
        value: 2,
        sourceScope: 'system',
      });
    });
  });

  it('the descriptor module is on the settings-registry barrel', () => {
    expect(barrel.STT_CAPTURE_GROUP_SETTINGS).toBe(STT_CAPTURE_GROUP_SETTINGS);
    expect(barrel.resolveSpeakerRoleDisplayLabels).toBe(resolveSpeakerRoleDisplayLabels);
  });
});
