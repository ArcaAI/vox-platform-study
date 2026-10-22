/**
 * TASK-1092 lane DT — the stored note follows its Document template exactly (owner directive
 * 2026-10-22): the template's section set, in the template's order, under the template's exact
 * headings; text under a heading the template does not have is MOVED into the matching template
 * section (never dropped); a section with nothing written carries the empty-section marker; and a
 * note written against ANOTHER template (SOAP, or the new-visit shape on a revisit) is reported as a
 * template mismatch.
 *
 * Fixtures are real notes from e2e round 17/19 (`.e2e-tools/t1079/r14/out`), synthetic patient.
 * The template section lists are the frozen ArcaAI Breast & Endocrine (BREN) v3 templates
 * (`arcaai-bren-soap-new-visit` / `arcaai-bren-soap-revisit`), in the template's order.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { conformNoteToTemplate, templateConformanceGaps } from '../note-template-conformance';
import { splitHeadedNote } from '../final-note-sections';
import { BREN_NEW_VISIT, BREN_REVISIT } from './fixtures/task1092-dt/bren-templates';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'task1092-dt', name), 'utf8');

const titles = (note: string) => splitHeadedNote(note).map((span) => span.title);
const bodyOf = (note: string, title: string) => {
  const span = splitHeadedNote(note).find((candidate) => candidate.title === title);
  return span ? note.slice(span.start, span.end) : undefined;
};

describe('TASK-1092 DT — a conformant real note is left byte-identical', () => {
  it('R19BA (BREN new visit, v1) — exactly the new-visit template, the recorded-facts trailer kept last', () => {
    const note = fixture('R19BA-new-visit-v1.md');
    const result = conformNoteToTemplate(note, BREN_NEW_VISIT);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(note);
    expect(result.templateMismatch).toBe(false);
    expect(result.trailers).toEqual(["Today's Recorded Facts"]);
  });

  it('R19BB (BREN revisit, v4) — exactly the revisit template, the en dash heading included', () => {
    const note = fixture('R19BB-revisit-v4.md');
    const result = conformNoteToTemplate(note, BREN_REVISIT);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(note);
    expect(result.templateMismatch).toBe(false);
  });
});

describe('TASK-1092 DT — a note written against another template is conformed and reported', () => {
  it('R17BB section regenerate: SOAP headings on a BREN revisit → the revisit template, text moved, mismatch reported', () => {
    const note = fixture('R17BB-revisit-soap-section-regen.md');
    const result = conformNoteToTemplate(note, BREN_REVISIT);

    expect(result.templateMismatch).toBe(true);
    expect(result.foreignHeadings).toEqual(['Subjective', 'Objective', 'Assessment', 'Plan']);
    // The template's sections, in its order, under its exact headings — then the platform trailer.
    expect(titles(result.content)).toEqual([...BREN_REVISIT.map((section) => section.title), "Today's Recorded Facts"]);
    // Nothing the model wrote is dropped: each SOAP body lands in its matching template section.
    expect(bodyOf(result.content, 'Presenting Complaints & Updates')).toContain('occasional nocturnal breathlessness (R1)');
    expect(bodyOf(result.content, 'New Findings & Complications')).toContain('Type 2 diabetes on metformin 500 mg BD');
    expect(bodyOf(result.content, 'Plan of Care – Current')).toContain('Advised diet control.');
    // Sections nothing was written under carry the empty-section marker.
    expect(bodyOf(result.content, 'Patient Identifiers')).toBe('Not discussed');
    expect(bodyOf(result.content, 'Prepared By & Signatories')).toBe('Not discussed');
    // The code-built facts block is carried verbatim.
    expect(bodyOf(result.content, "Today's Recorded Facts")).toContain('BP 146/90 mmHg · HR 82 bpm');

    const gaps = templateConformanceGaps(result, { templateSlug: 'arcaai-bren-soap-revisit', visitType: 'revisit' });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ kind: 'template_conformance' });
    expect(gaps[0]!.detail).toContain('arcaai-bren-soap-revisit');
    expect(gaps[0]!.detail).toContain('Subjective, Objective, Assessment, Plan');
  });

  it('a revisit note written with the NEW-visit sections is a mismatch, conformed onto the revisit template', () => {
    const note = fixture('R19BA-new-visit-v1.md');
    const result = conformNoteToTemplate(note, BREN_REVISIT);

    expect(result.templateMismatch).toBe(true);
    expect(titles(result.content)).toEqual([...BREN_REVISIT.map((section) => section.title), "Today's Recorded Facts"]);
    // Same-meaning sections move by name: Presenting Complaints, Physical Examination, Investigations, Plan of Care.
    expect(bodyOf(result.content, 'Presenting Complaints & Updates')).toContain('Tightness in chest when climbing stairs');
    expect(bodyOf(result.content, 'Clinical Examination Updates')).toContain('152/94 mmHg');
    expect(bodyOf(result.content, 'Investigations Compared')).toContain('ECG ordered today');
    expect(bodyOf(result.content, 'Plan of Care – Current')).toContain('Starting Aspirin 75mg once daily after food');
    expect(bodyOf(result.content, 'Treatment History & Response')).toContain('Metformin 500 mg BD');
    // Diagnosis has no revisit section of its own: it goes to the findings section, labelled.
    expect(bodyOf(result.content, 'New Findings & Complications')).toContain('Diagnosis: Tightness on exertion could be angina');
    // No word of the source note is lost.
    for (const word of ['Penicillin', 'Mother had diabetes', 'Stopped smoking five years ago', 'Do not wait']) {
      expect(result.content).toContain(word);
    }
  });
});

describe('TASK-1092 DT — heading-level deviations inside the right template', () => {
  const revisit = fixture('R19BB-revisit-v4.md');

  it('a heading differing only in punctuation becomes the template text (hyphen → en dash)', () => {
    const note = revisit.replace('## Plan of Care – Current', '## Plan of Care - Current:');
    const result = conformNoteToTemplate(note, BREN_REVISIT);
    expect(result.content).toBe(revisit);
    expect(result.renamed).toEqual([{ from: 'Plan of Care - Current', to: 'Plan of Care – Current' }]);
    expect(result.templateMismatch).toBe(false);
  });

  it('sections in another order are put back in the template order', () => {
    const spans = splitHeadedNote(revisit);
    const block = (title: string) => {
      const index = spans.findIndex((span) => span.title === title);
      return `## ${title}\n${revisit.slice(spans[index]!.start, spans[index]!.end)}`;
    };
    const swapped = revisit
      .replace(block('Investigations Compared'), '§§')
      .replace(block('Clinical Examination Updates'), block('Investigations Compared'))
      .replace('§§', block('Clinical Examination Updates'));
    expect(titles(swapped).indexOf('Investigations Compared')).toBeLessThan(titles(swapped).indexOf('Clinical Examination Updates'));
    const result = conformNoteToTemplate(swapped, BREN_REVISIT);
    expect(result.content).toBe(revisit);
    expect(result.reordered).toBe(true);
  });

  it('a missing section is added with the empty-section marker, in its place', () => {
    const note = revisit.replace('## Prepared By & Signatories\nNot discussed\n\n', '');
    const result = conformNoteToTemplate(note, BREN_REVISIT);
    expect(result.content).toBe(revisit);
    expect(result.added).toEqual(['prepared_by_signatories']);
  });

  it('an extra non-template heading is moved into its matching section, never dropped', () => {
    const note = revisit.replace(
      '## Follow-Up & Monitoring Strategy\n',
      '## Follow up\nReturn in 2 weeks if worse.\n\n## Follow-Up & Monitoring Strategy\n',
    );
    const result = conformNoteToTemplate(note, BREN_REVISIT);
    expect(titles(result.content)).toEqual([...BREN_REVISIT.map((section) => section.title), "Today's Recorded Facts"]);
    expect(bodyOf(result.content, 'Follow-Up & Monitoring Strategy')).toContain('Return in 2 weeks if worse.');
    expect(bodyOf(result.content, 'Follow-Up & Monitoring Strategy')).toContain('Review in 4 weeks with a fasting sugar');
    expect(result.moved).toEqual([{ fromTitle: 'Follow up', toKey: 'follow_up_monitoring_strategy', how: 'name' }]);
    expect(result.templateMismatch).toBe(false);
    expect(templateConformanceGaps(result, { templateSlug: 'arcaai-bren-soap-revisit', visitType: 'revisit' })).toEqual([]);
  });

  it('a heading nothing matches is kept with the section before it, labelled, and reported', () => {
    const note = revisit.replace(
      '## Investigations Compared\n',
      '## Encounter 1 (2026-10-22 07:20 UTC)\nECG ordered.\n\n## Investigations Compared\n',
    );
    const result = conformNoteToTemplate(note, BREN_REVISIT);
    expect(titles(result.content)).toEqual([...BREN_REVISIT.map((section) => section.title), "Today's Recorded Facts"]);
    expect(bodyOf(result.content, 'Clinical Examination Updates')).toContain('Encounter 1 (2026-10-22 07:20 UTC): ECG ordered.');
    const gaps = templateConformanceGaps(result, { templateSlug: 'arcaai-bren-soap-revisit', visitType: 'revisit' });
    expect(gaps).toEqual([expect.objectContaining({ kind: 'template_conformance', sectionKey: 'clinical_examination_updates' })]);
  });

  it('a body line the client would read as a heading is demoted to plain text, its words kept', () => {
    // The template's own sub-item spelling (`**General Exam:**`) on a line of its own.
    const note = revisit.replace('The nurse checked blood pressure', '**General Exam:**\nThe nurse checked blood pressure');
    expect(titles(note)).toContain('General Exam');
    const result = conformNoteToTemplate(note, BREN_REVISIT);
    expect(titles(result.content)).toEqual([...BREN_REVISIT.map((section) => section.title), "Today's Recorded Facts"]);
    expect(bodyOf(result.content, 'Clinical Examination Updates')).toBe(
      'General Exam:\nThe nurse checked blood pressure again at 146/90 mmHg and pulse is 82 [S62 E2].',
    );
    expect(result.demoted).toEqual(['General Exam']);
  });

  it('a template heading written in bold is a section boundary under the exact heading', () => {
    const note = revisit.replace('## Interval Since Last Visit', '**Interval Since Last Visit:**');
    expect(conformNoteToTemplate(note, BREN_REVISIT).content).toBe(revisit);
  });

  it('is idempotent', () => {
    const once = conformNoteToTemplate(fixture('R17BB-revisit-soap-section-regen.md'), BREN_REVISIT).content;
    const twice = conformNoteToTemplate(once, BREN_REVISIT);
    expect(twice.changed).toBe(false);
    expect(twice.content).toBe(once);
  });

  it('an empty note stays empty; an empty template changes nothing', () => {
    expect(conformNoteToTemplate('', BREN_REVISIT)).toMatchObject({ content: '', changed: false });
    expect(conformNoteToTemplate(revisit, [])).toMatchObject({ content: revisit, changed: false });
  });
});
