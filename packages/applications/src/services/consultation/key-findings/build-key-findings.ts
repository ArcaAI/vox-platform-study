/**
 * TASK-1074 (key-findings contract) — an encounter's Key Findings as served WITH its note.
 *
 * Input is the encounter's stored live entities (what the clinician saw as Key Findings while the
 * note was written). They pass the SAME hygiene the live lane applies (`sanitizeLiveEntities`: no
 * sentence-length span, no case/punctuation repeat, the model's label rules) and are then located
 * in the note they are served with. Offsets computed against the live draft are never carried over:
 * applied to the final note they pointed at unrelated sentences.
 */
import { sanitizeLiveEntities, type LabelRule } from '../live-documentation/realtime/entity-hygiene';
import { finalNoteSections } from '../summary/final-note-sections';
import type { KeyFindingDto } from './dto/key-finding.dto';

export interface KeyFindingSectionSpan {
  sectionKey: string;
  start: number;
  end: number;
}

export interface BuildKeyFindingsOptions {
  labelRules?: readonly LabelRule[];
  /** The note's located sections; derived from `content`'s headings when absent. */
  sections?: readonly KeyFindingSectionSpan[];
}

export function buildKeyFindings(
  entities: ReadonlyArray<{ text: string; type: string }>,
  content: string,
  options: BuildKeyFindingsOptions = {},
): KeyFindingDto[] {
  const cleaned = sanitizeLiveEntities(
    entities.map((entity) => ({ text: entity.text, type: entity.type })),
    { labelRules: options.labelRules },
  );
  const note = content ?? '';
  const haystack = note.toLowerCase();
  const sections: readonly KeyFindingSectionSpan[] = options.sections ?? finalNoteSections(note) ?? [];
  return cleaned.map((entity) => {
    const text = entity.text.trim();
    const finding: KeyFindingDto = { text, type: entity.type };
    const at = haystack.indexOf(text.toLowerCase());
    if (at < 0) return finding;
    finding.start = at;
    finding.end = at + text.length;
    const section = sections.find((span) => at >= span.start && at < span.end);
    if (section) finding.sectionKey = section.sectionKey;
    return finding;
  });
}
