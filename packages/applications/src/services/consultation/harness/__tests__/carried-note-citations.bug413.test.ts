/**
 * BUG-413 — a revisit note cited the PREVIOUS visit's facts with the CURRENT visit's segment labels.
 *
 * Labels are per consultation (`S` = segment seq, `E` = encounter seq), so a parent's `[S4 E1]` and
 * its child's `[S4 E1]` name different utterances. The parent's note was carried into the child's
 * prompt with its own labels intact, and the model reused them. Owner decision OD-1 (2026-10-31): a
 * carried-over fact is UNCITED — the note a later visit carries has no citation labels, while the
 * read model (what a client is shown) keeps the stored note as it is.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';
import { citationLabelsOf } from '@arcaai/types';

import { selectAuthoritativeNoteText, selectCarriedNoteText, stripCarriedCitations } from '../prior-visit-summary';
import { resolveSameDayPrequel } from '../same-day-prequel';

/** Visit A's signed note, as reproduced locally (consultation 01a18ffb…). */
const VISIT_A_NOTE = [
  'Presenting Complaint:',
  '- Feeling very tired for three weeks, with bleeding gums [S2 E1].',
  '- Mild fever at night and weight loss of about three kilos [S4 E1 Patient 00:41].',
  'Plan:',
  '[S5 E1] CBC and peripheral smear ordered [R1].',
].join('\n');

const reader = (content: string) => ({
  findByType: vi.fn(async (_id: string, type: ContextItemType) =>
    type === ContextItemType.SIGNED_NOTE ? [{ content, createdAt: new Date('2026-10-31T04:00:00.000Z') }] : [],
  ),
});

describe('BUG-413 — the carried note has no citation labels', () => {
  it('selectCarriedNoteText strips every label and keeps the text', async () => {
    const carried = await selectCarriedNoteText(reader(VISIT_A_NOTE), 'visit-a');

    expect(carried).not.toBeNull();
    expect(citationLabelsOf(carried!)).toEqual([]);
    expect(carried).toContain('Mild fever at night and weight loss of about three kilos.');
    expect(carried).toContain('- Feeling very tired for three weeks, with bleeding gums.');
    expect(carried).toContain('CBC and peripheral smear ordered.');
  });

  it('selectAuthoritativeNoteText is unchanged: the read model shows the stored note', async () => {
    await expect(selectAuthoritativeNoteText(reader(VISIT_A_NOTE), 'visit-a')).resolves.toBe(VISIT_A_NOTE);
  });

  it('a note with no usable text is still null', async () => {
    await expect(selectCarriedNoteText(reader('   '), 'visit-a')).resolves.toBeNull();
  });

  it('the same-day prequel block carries the earlier visit uncited', async () => {
    const day = new Date('2026-10-31T00:00:00.000Z');
    const morning = {
      id: 'visit-a',
      tenantId: 't',
      patientId: 'p',
      appointmentDate: day,
      status: 'APPROVED',
      createdAt: new Date('2026-10-31T03:30:00.000Z'),
    };
    const afternoon = { ...morning, id: 'visit-b', parentConsultationId: 'visit-a', status: 'RECORDING' };
    const consultationRepository = { findById: vi.fn(async () => morning) };

    const prequel = await resolveSameDayPrequel({ consultationRepository, contextItemRepository: reader(VISIT_A_NOTE) }, afternoon);

    expect(prequel.summary.startsWith('### Earlier visit today (03:30 UTC, status APPROVED)\n')).toBe(true);
    expect(prequel.summary).toContain('weight loss of about three kilos');
    expect(citationLabelsOf(prequel.summary)).toEqual([]);
  });
});

/**
 * The harness writes more citation forms into a stored note than `stripCitationLabels` (the export
 * contract) removes: joined runs `[S2, S5]` (`coverage.py` `_join_citation_runs`), ledger-fact
 * labels `[E1-F4 dose_change]`, and a ledger line quoted as its citation, nested.
 */
describe('BUG-413 — every citation form the harness stores is removed from a carried note', () => {
  it.each([
    ['Fever at night [S2, S5].', 'Fever at night.'],
    ['Fever [S2; S5 E1 Patient 00:41].', 'Fever.'],
    ['Metformin raised to 1 g [E1-F4 dose_change].', 'Metformin raised to 1 g.'],
    ['Penicillin allergy [E1-F4 allergy: Patient is allergic to penicillin. [S7, S33]].', 'Penicillin allergy.'],
    ['BP 150/95 [S8 E1, R1].', 'BP 150/95.'],
    ['Range [S71-S73 E2].', 'Range.'],
    ['[S2, S5] Tired for three weeks.', 'Tired for three weeks.'],
  ])('%s', (input, expected) => {
    expect(stripCarriedCitations(input)).toBe(expected);
  });

  it('leaves bracketed text that names no label', () => {
    expect(stripCarriedCitations('Plan [see attached] and [Dr Rao].')).toBe('Plan [see attached] and [Dr Rao].');
  });

  it('selectCarriedNoteText applies it', async () => {
    await expect(selectCarriedNoteText(reader('Fever [S2, S5]. Dose [E1-F4 dose_change].'), 'visit-a')).resolves.toBe('Fever. Dose.');
  });
});
