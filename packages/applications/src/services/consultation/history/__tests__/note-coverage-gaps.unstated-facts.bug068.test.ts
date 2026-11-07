/**
 * BUG-068 (owner, 2026-11-06) — today's complaint or a stated result can leave the note with no
 * warning, because neither is a critical fact. The coverage READ names them, warn-only: the stored
 * report, its status and the restorer are untouched, and these gaps never ask for review.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { buildNoteCoverageGaps } from '../note-coverage-gaps';

const report = (status = 'complete') => ({
  schema: 'hope.note_coverage.v1',
  status,
  repairPasses: 0,
  criticalFacts: { total: 1, present: 1, missing: [] },
  numbers: { total: 0, matched: 0, unsupported: 0 },
  citations: { total: 0, resolved: 0, unresolved: [] },
  gaps: [],
});

const fact = (id: number, kind: LedgerFact['kind'], key: string, statement: string, overrides: Partial<LedgerFact> = {}): LedgerFact => ({
  factId: `E1-F${id}`,
  key,
  kind,
  statement,
  critical: false,
  numbers: [],
  aliases: [],
  citations: [`seg-${id}`],
  ...overrides,
});

const ledger = (facts: LedgerFact[]) =>
  ({
    sources: facts.flatMap((entry) => entry.citations.map((id) => ({ segmentId: id, versionNumber: 1, label: `S${id.slice(4)}` }))),
    facts,
  }) as unknown as FactLedgerV1;

const read = (noteContent: string, facts: LedgerFact[], status = 'complete') =>
  buildNoteCoverageGaps({ noteId: 'n1', consultationId: 'c1', encounterSeq: 1, report: report(status), noteContent, ledger: ledger(facts) });

const KNEE = fact(1, 'complaint', 'complaint:knee_swelling', 'Knee swelling for three days');
const PLATELETS = fact(2, 'result', 'result:platelets', 'Platelets 210', { numbers: [{ value: '210' }] });

describe('BUG-068 — unstated facts on the coverage read', () => {
  it('names a complaint and a stated result the note leaves out', () => {
    const out = read('## Plan\nRest and ice. [S9]', [KNEE, PLATELETS]);

    expect(out.gaps.map((gap) => gap.detail)).toEqual([
      'complaint may not be in the note: Knee swelling for three days',
      'result may not be in the note: Platelets 210',
    ]);
    expect(out.counts).toEqual({ total: 2, safetyCritical: 0 });
  });

  it('warns only: a complete report stays complete and asks for no review', () => {
    const out = read('## Plan\nRest and ice.', [KNEE]);

    expect(out.status).toBe('complete');
    expect(out.reviewRequired).toBe(false);
    expect(out.gaps[0]).toMatchObject({ kind: 'unstated_fact', category: 'other', safetyCritical: false, sectionKey: null });
  });

  it('stays quiet when the note states them', () => {
    expect(read('## History\nSwelling of the right knee.\n## Results\nPlatelet count 210.', [KNEE, PLATELETS]).gaps).toEqual([]);
  });

  it('counts a sentence citing the fact’s own line as stating it', () => {
    expect(read('## History\nSwollen joint. [S1 E1]', [KNEE]).gaps).toEqual([]);
  });

  it('does not read a number inside another number as the result', () => {
    expect(read('## Results\nPlatelets 2100.', [PLATELETS]).gaps).toHaveLength(1);
  });

  it('leaves out critical, superseded and other facts, and a result with no number', () => {
    const facts = [
      fact(3, 'complaint', 'complaint:chest_pain', 'Chest pain', { critical: true }),
      fact(4, 'complaint', 'complaint:fever', 'Fever', { supersededBy: 'E1-F1' }),
      fact(5, 'history', 'history:gout', 'Gout in 2019'),
      fact(6, 'result', 'result:xray', 'X-ray clear'),
    ];

    expect(read('## Plan\nRest.', facts).gaps).toEqual([]);
  });

  it('sorts after the stored gaps and adds nothing without a ledger or a report', () => {
    const stored = { ...report('gaps'), gaps: [{ kind: 'missing_fact', detail: 'allergy fact is not stated in the note: penicillin.' }] };
    const out = buildNoteCoverageGaps({
      noteId: 'n1',
      consultationId: 'c1',
      encounterSeq: 1,
      report: stored,
      noteContent: 'Rest.',
      ledger: ledger([KNEE]),
    });

    expect(out.gaps.map((gap) => gap.kind)).toEqual(['missing_fact', 'unstated_fact']);
    expect(buildNoteCoverageGaps({ noteId: 'n1', consultationId: 'c1', encounterSeq: 1, report: report(), noteContent: 'Rest.' }).gaps).toEqual([]);
    expect(
      buildNoteCoverageGaps({ noteId: 'n1', consultationId: 'c1', encounterSeq: 1, report: null, noteContent: 'Rest.', ledger: ledger([KNEE]) }).gaps,
    ).toEqual([]);
  });
});
