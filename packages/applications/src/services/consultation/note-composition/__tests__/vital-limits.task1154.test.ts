/**
 * TASK-1154 — the vital limits are configuration: tenant → SYSTEM through the settings registry, carried on
 * the plan to the harness. An unusable value leaves the plan without limits, and the check does not run.
 */
import { describe, expect, it, vi } from 'vitest';
import { composeFromSnapshot, NoteInputComposerService, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { coverageResultV1Schema, notePlanV1Schema } from '../note-plan.types';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import {
  CONSULTATION_NOTE_COMPOSITION_SETTINGS,
  NOTE_VITAL_LIMITS_DEFAULT,
  NOTE_VITAL_LIMITS_KEY,
  vitalLimitsProblem,
} from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { categorizeCoverageGap } from '../../history/note-coverage-gaps';

const LIMITS = NOTE_VITAL_LIMITS_DEFAULT;

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};
const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'lm-studio:gemma' });
const snapshot = {
  consultationId: 'c1',
  tenantId: 't1',
  model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
  headings: [{ key: 'plan', title: 'Plan of Care' }],
  encounters: [
    {
      seq: 1,
      visitType: 'new-visit',
      segments: [{ id: 's1', versionNumber: 1, segmentSeq: 1, speaker: 'Doctor', t0Ms: 0, text: 'Right knee pain.' }],
      ledger: null,
      startedAt: '2026-11-02T03:40:00.000Z',
    },
  ],
  legacyTranscripts: [],
  preSummary: null,
  background: [],
  results: [],
  attachmentTranscripts: [],
  draft: null,
} as unknown as NoteSourceSnapshot;
const compose = (extra: object) =>
  composeFromSnapshot(snapshot, { mode: 'final', system: 'S', settings: SETTINGS, counter: exact, planId: 'p', ...extra });

describe('TASK-1154 — the descriptor', () => {
  it('is a tenant-overridable setting with a platform default', () => {
    const descriptor = CONSULTATION_NOTE_COMPOSITION_SETTINGS.find((d) => d.key === NOTE_VITAL_LIMITS_KEY);
    expect(descriptor).toMatchObject({ maxScope: 'tenant', tier: 'global-kv', default: NOTE_VITAL_LIMITS_DEFAULT });
    expect(descriptor?.globalOnly).toBeFalsy();
  });

  it('accepts a whole limit set and refuses a partial or inverted one', () => {
    expect(vitalLimitsProblem(LIMITS)).toBeUndefined();
    const { pulse: _pulse, ...partial } = LIMITS;
    for (const bad of [
      {},
      partial,
      { ...LIMITS, pulse: { min: 300, max: 20 } },
      { ...LIMITS, pulse: { min: 20, max: 20 } },
      { ...LIMITS, spo2: { min: -1, max: 100 } },
      { ...LIMITS, spo2: { min: '40', max: 100 } },
      { ...LIMITS, spo2: { min: 40, max: Number.POSITIVE_INFINITY } },
      'pulse',
      [],
      null,
    ]) {
      expect(vitalLimitsProblem(bad), JSON.stringify(bad)).toEqual(expect.any(String));
    }
  });
});

describe('TASK-1154 — the plan', () => {
  it('carries the limits on coverage, and parses', async () => {
    const plan = await compose({ vitalLimits: LIMITS });
    expect(plan.coverage.vitalLimits).toEqual(LIMITS);
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('has no key without limits, parses, and the input digest ignores them', async () => {
    const off = await compose({});
    expect(off.coverage).not.toHaveProperty('vitalLimits');
    expect(notePlanV1Schema.safeParse(off).success).toBe(true);
    expect((await compose({ vitalLimits: LIMITS })).inputDigest).toBe(off.inputDigest);
  });
});

describe('TASK-1154 — resolution', () => {
  const resolved = async (value: unknown) => {
    const resolveEffective = vi.fn(async (key: string) => ({ value: key === NOTE_VITAL_LIMITS_KEY ? value : undefined }));
    const service = Object.create(NoteInputComposerService.prototype) as Record<string, unknown>;
    service.effectiveSettings = { resolveEffective };
    service.logger = { warn: vi.fn() };
    const settings = (await (service.resolveSettings as (t: string) => Promise<{ vitalLimits: unknown }>).call(service, 't1')) as {
      vitalLimits: unknown;
    };
    return { limits: settings.vitalLimits, resolveEffective };
  };

  it('reads the effective value for the job tenant', async () => {
    const tenant = { ...LIMITS, pulse: { min: 10, max: 350 } };
    const { limits, resolveEffective } = await resolved(tenant);
    expect(limits).toEqual(tenant);
    expect(resolveEffective).toHaveBeenCalledWith(NOTE_VITAL_LIMITS_KEY, { tenantId: 't1' });
  });

  it('treats an unusable value as no limits', async () => {
    expect((await resolved({ pulse: { min: 1, max: 2 } })).limits).toBeNull();
    expect((await resolved(null)).limits).toBeNull();
  });
});

describe('TASK-1154 — the stored gap', () => {
  it('parses in a coverage report and is a vital in the console', () => {
    const gap = { kind: 'implausible_vital' as const, sectionKey: 'examination', detail: 'The note states pulse 808.' };
    expect(categorizeCoverageGap(gap)).toBe('vital');
    expect(
      coverageResultV1Schema.safeParse({
        schema: 'hope.note_coverage.v1',
        status: 'gaps',
        repairPasses: 0,
        criticalFacts: { total: 0, present: 0, missing: [] },
        numbers: { total: 0, matched: 0, unsupported: 0 },
        citations: { total: 0, resolved: 0, unresolved: [] },
        gaps: [gap],
      }).success,
    ).toBe(true);
  });
});
