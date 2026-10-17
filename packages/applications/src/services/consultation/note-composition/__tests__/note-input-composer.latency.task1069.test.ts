import { describe, expect, it, vi } from 'vitest';

import { NoteInputComposerService, composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { notePlanV1Schema, type NotePlanV1 } from '../note-plan.types';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import {
  NOTE_PARALLEL_ENABLED_KEY,
  NOTE_PARALLEL_MAX_GROUPS_KEY,
} from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';

/** TASK-1069 S4 — the composer's half of latency grouping: settings, directives, weights. */

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};

const HEADINGS = [
  { key: 'chief_complaint', title: 'Chief Complaint' },
  { key: 'hpi', title: 'History of Present Illness' },
  { key: 'allergies', title: 'Allergies' },
  { key: 'medications', title: 'Current Medications' },
  { key: 'pmh', title: 'Past Medical History' },
  { key: 'social', title: 'Social History' },
  { key: 'exam', title: 'Examination' },
  { key: 'results', title: 'Results' },
  { key: 'assessment', title: 'Assessment' },
  { key: 'plan', title: 'Plan' },
  { key: 'follow_up', title: 'Follow-up' },
  { key: 'education', title: 'Patient Education' },
];

const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'x' });

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'lms-gemma', wireModelId: 'gemma-4-e2b-it-qat', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        segments: [{ id: 'seg-1', versionNumber: 1, segmentSeq: 1, speaker: 'patient', t0Ms: 1000, text: 'Chest tightness for two days.' }],
        ledger: null,
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: null,
    ...overrides,
  };
}

const ON = { enabled: true, maxGroups: 3, kvBudgetTokens: 32768 };

async function compose(snap: NoteSourceSnapshot, settings: NoteCompositionSettings): Promise<NotePlanV1> {
  return composeFromSnapshot(snap, { mode: 'final', system: 'Write the note.', settings, counter: exact, planId: 'plan-1' });
}

describe('composeFromSnapshot — latency groups', () => {
  it('writes the note in one call when the switch is off', async () => {
    const plan = await compose(snapshot(), SETTINGS);
    expect(plan.calls).toHaveLength(1);
    expect(plan.calls[0].directive).toMatch(/^Write all sections: /);
  });

  it('splits a twelve-section note into three groups, each told what the others write', async () => {
    const plan = await compose(snapshot(), { ...SETTINGS, parallel: ON });
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
    expect(plan.calls.map((c) => c.callId)).toEqual(['g1', 'g2', 'g3']);
    expect(plan.budget.parallel).toMatchObject({ mode: 'latency', groups: 3, maxParallel: 3 });

    const [first, second] = plan.calls;
    expect(first.directive).toContain('Write only these sections: Chief Complaint, History of Present Illness, Allergies, Current Medications.');
    expect(first.directive).toContain('are written separately');
    expect(first.directive).toContain('Do not write or restate them');
    // The group that owns allergies + medications is not told to leave them out.
    expect(first.directive).not.toContain('another call writes');

    // Every other group is told where allergies and medications live.
    expect(second.directive).toContain('Past Medical History');
    expect(second.directive).toContain('Allergies are stated only under Allergies');
    expect(second.directive).toContain('current medications only under Current Medications');
  });

  it('balances the groups by the earlier draft: a long section gets a group to itself', async () => {
    const long = 'x '.repeat(1500);
    const latestText = HEADINGS.map((h, i) => `## ${h.title}\n${i === 1 ? long : 'short'}`).join('\n\n');
    const plan = await compose(snapshot({ draft: { itemId: 'd1', versionNumber: 1, latestText, aiText: latestText } }), {
      ...SETTINGS,
      parallel: { ...ON, maxGroups: 2 },
    });
    expect(plan.calls).toHaveLength(2);
    expect(plan.calls[0].sectionKeys).toEqual(['chief_complaint', 'hpi']);
  });
});

describe('NoteInputComposerService — parallel settings', () => {
  function service(values: Record<string, unknown>) {
    const effectiveSettings = {
      resolveEffective: vi.fn(async (key: string) => {
        if (!(key in values)) throw new Error(`unresolved ${key}`);
        return { value: values[key] };
      }),
    };
    return new NoteInputComposerService({} as never, {} as never, {} as never, undefined, effectiveSettings as never);
  }
  const resolve = (svc: NoteInputComposerService, provider: string, contextWindow = 32768) =>
    (svc as unknown as { resolveParallel(p: string, w: number, t: string): Promise<unknown> }).resolveParallel(provider, contextWindow, 't1');

  it('is off when no row says otherwise', async () => {
    expect(await resolve(service({}), 'lm-studio')).toEqual({ enabled: false, maxGroups: 3, kvBudgetTokens: 16384 });
  });

  it('reads the switch, the group cap and the LM Studio user-lane KV budget', async () => {
    const svc = service({
      [NOTE_PARALLEL_ENABLED_KEY]: true,
      [NOTE_PARALLEL_MAX_GROUPS_KEY]: 2,
      'lmStudio.serving.contextLength': 65536,
      'lmStudio.serving.finalizeKvBudgetFraction': 0.5,
    });
    expect(await resolve(svc, 'lm-studio')).toEqual({ enabled: true, maxGroups: 2, kvBudgetTokens: 32768 });
  });

  it('applies no KV budget to a model with no LM Studio pool', async () => {
    expect(await resolve(service({ [NOTE_PARALLEL_ENABLED_KEY]: true }), 'azure-openai')).toEqual({
      enabled: true,
      maxGroups: 3,
      kvBudgetTokens: null,
    });
  });
});
