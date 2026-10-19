/**
 * TASK-1079 round 15 (lane K, items 2 and 3).
 *
 * * Item 2 — e2e r15 encounter 2: "I am also referring you for a treadmill stress test next week" was
 *   missing from the note; the ledger had no fact for it. Once the extractor records a referral as an
 *   `order` (seed instruction + `referral:` key → order), it is a critical fact the coverage check
 *   requires — the order stays in the transcript, not the Today block (TASK-1066: one occurrence).
 * * Item 3 — the same note cited fact-ledger row ids ("[E2-F63]") eight times, each an
 *   `unresolved_citation` gap. The directive every call ends with says only the bracketed source labels
 *   are citations; a ledger row's id never is.
 */
import { describe, expect, it } from 'vitest';

import { NOTE_CONTENT_RULE, composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import type { FactLedgerV1 } from '../../fact-ledger/fact-ledger.schema';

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

const fact = (factId: string, kind: FactLedgerV1['facts'][number]['kind'], key: string, statement: string, citations: string[]) => ({
  factId,
  key,
  kind,
  statement,
  critical: true,
  numbers: [],
  aliases: [],
  citations,
});

function snapshot(): NoteSourceSnapshot {
  const facts = [
    fact('E1-F1', 'order', 'order:treadmill_stress_test', 'Referred for a treadmill stress test next week.', ['seg-66']),
    fact('E1-F2', 'follow_up', 'follow_up:review', 'Review in 4 weeks with a fasting sugar.', ['seg-90']),
  ];
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: [
      { key: 'plan_of_care_current', title: 'Plan of Care – Current' },
      { key: 'follow_up_monitoring_strategy', title: 'Follow-Up & Monitoring Strategy' },
    ],
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        startedAt: '2026-10-19T11:54:00.000Z',
        segments: [
          {
            id: 'seg-66',
            versionNumber: 1,
            segmentSeq: 66,
            speaker: 'Doctor',
            t0Ms: 1000,
            text: 'I am also referring you for a treadmill stress test next week.',
          },
          { id: 'seg-90', versionNumber: 1, segmentSeq: 90, speaker: 'Doctor', t0Ms: 9000, text: 'Review in four weeks with a fasting sugar.' },
        ],
        ledger: {
          itemId: 'ledger-1',
          versionNumber: 1,
          ledger: {
            schema: 'hope.fact_ledger.v1',
            consultationId: 'c1',
            encounterSeq: 1,
            inputDigest: 'sha256:1',
            sources: [],
            attachmentSources: [],
            agent: { slug: 'fact-ledger-extraction', version: 1 },
            model: 'gemma',
            createdAt: '2026-10-19T12:00:00.000Z',
            facts,
            stats: { segmentCount: 2, attachmentCount: 0, factCount: 2, criticalCount: 2, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
          },
        },
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: null,
  };
}

const compose = (snap: NoteSourceSnapshot) =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });

describe('item 2 — a referral recorded as an order is a critical fact the note must state', () => {
  it('is in the coverage set, cited to its line', async () => {
    const plan = await compose(snapshot());
    const referral = plan.coverage.criticalFacts?.find((entry) => entry.factId === 'E1-F1');
    expect(referral).toMatchObject({ kind: 'order' });
  });
});

describe('item 3 — a ledger row id is never a citation', () => {
  it('the content rule says to cite source labels only', () => {
    expect(NOTE_CONTENT_RULE).toContain(
      'Cite only the bracketed source labels the inputs carry (a transcript line, uploaded audio or result label); the id that starts a fact-ledger row is not a citation and is never written in the note.',
    );
  });

  it('every call directive ends with it', async () => {
    const plan = await compose(snapshot());
    for (const call of plan.calls) expect(call.directive.endsWith(` ${NOTE_CONTENT_RULE}`)).toBe(true);
  });
});
