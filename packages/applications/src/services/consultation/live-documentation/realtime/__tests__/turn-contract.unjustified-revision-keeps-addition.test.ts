/**
 * A turn that carries BOTH an `addition` and a `revision` without a `contradiction` must not lose the
 * addition.
 *
 * Live run 2026-10-13 (three concurrent consultations, same audio, gemma-4-e2b): one consultation's
 * first flush emitted ~1.2k completion tokens yet stored 94 characters — "None" in thirteen sections
 * and "Name: Not stated" in the fourteenth — and every later flush refused all fourteen sections
 * (`turnRefusedRewrites: 14`) while the draft never moved. The fold let `revision` win over
 * `addition` unconditionally: on an empty section the bare `revision` ("None") became the first
 * content and the real `addition` was discarded; on a section with content the `revision` was
 * refused for lack of a contradiction AND the `addition` was discarded with it.
 *
 * `revision` is the stronger claim only when it can be applied — with a contradiction. Without one,
 * the addition is the ordinary contribution and is folded as if the revision were absent; on a
 * section that already has content the refused revision is still counted.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn } from '../turn-contract';

const compiled = compileDocumentTemplate({
  title: 'SOAP Note',
  sections: [
    { key: 'subjective', title: 'Subjective', form: 'PROSE', required: true },
    { key: 'objective', title: 'Objective', form: 'PROSE' },
    { key: 'assessment', title: 'Assessment', form: 'PROSE' },
    { key: 'plan', title: 'Plan', form: 'PROSE' },
  ],
} as never);

const empty = [
  { title: 'Subjective', content: '' },
  { title: 'Objective', content: '' },
  { title: 'Assessment', content: '' },
  { title: 'Plan', content: '' },
];

describe('applyTurn — a revision without a contradiction never discards the addition beside it', () => {
  it('on an EMPTY section the addition is the first content, not the bare revision', () => {
    const turn = {
      subjective: { addition: 'Chest tightness for two weeks on exertion.', revision: 'None' },
      objective: { addition: 'BP 152/94 mmHg, pulse 88.', revision: 'None' },
    };

    const { sections, writes, refusals } = applyTurn(empty, turn, compiled);

    expect(sections[0]!.content).toBe('Chest tightness for two weeks on exertion.');
    expect(sections[1]!.content).toBe('BP 152/94 mmHg, pulse 88.');
    expect(writes.map((write) => [write.sectionKey, write.content])).toEqual([
      ['subjective', 'Chest tightness for two weeks on exertion.'],
      ['objective', 'BP 152/94 mmHg, pulse 88.'],
    ]);
    expect(refusals).toEqual([]);
  });

  it('on a section WITH content the revision is refused and the addition is still appended', () => {
    const prior = [
      { title: 'Subjective', content: 'Cough for three days.' },
      { title: 'Objective', content: '' },
      { title: 'Assessment', content: '' },
      { title: 'Plan', content: '' },
    ];
    const turn = { subjective: { addition: 'Now reports fever.', revision: 'Cough and fever.' } };

    const { sections, writes, refusals } = applyTurn(prior, turn, compiled);

    expect(sections[0]!.content).toBe('Cough for three days.\n\nNow reports fever.');
    expect(writes).toEqual([expect.objectContaining({ sectionKey: 'subjective', mode: 'append', content: 'Now reports fever.' })]);
    expect(refusals).toEqual([{ sectionKey: 'subjective', reason: 'revision-without-contradiction' }]);
  });

  it('a revision WITH a contradiction still wins over the addition (unchanged)', () => {
    const prior = [
      { title: 'Subjective', content: 'Cough for three days.' },
      { title: 'Objective', content: '' },
      { title: 'Assessment', content: '' },
      { title: 'Plan', content: '' },
    ];
    const turn = { subjective: { addition: 'Also fever.', revision: 'Cough for five days.', contradiction: 'Patient corrected the duration.' } };

    const { sections, writes, refusals } = applyTurn(prior, turn, compiled);

    expect(sections[0]!.content).toBe('Cough for five days.');
    expect(writes).toEqual([expect.objectContaining({ sectionKey: 'subjective', mode: 'replace' })]);
    expect(refusals).toEqual([]);
  });
});
