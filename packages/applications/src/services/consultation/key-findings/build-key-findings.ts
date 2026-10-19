/**
 * TASK-1074 (key-findings contract) — an encounter's Key Findings as served WITH its note.
 *
 * Input is the encounter's stored live entities (what the clinician saw as Key Findings while the
 * note was written). They pass the SAME hygiene the live lane applies (`sanitizeLiveEntities`: no
 * sentence-length span, no case/punctuation repeat, the model's label rules) and are then located
 * in the note they are served with. Offsets computed against the live draft are never carried over:
 * applied to the final note they pointed at unrelated sentences.
 *
 * TASK-1075 — the row's whole hygiene config (stoplist / minChars / labelPrecedence beside the
 * lexicon), one finding per normalised text (the surface form the note carries wins the tie), and
 * offsets located on word boundaries only.
 *
 * TASK-1077 — the note served is the hygiene's CONTEXT: a mention it states as an allergy takes the
 * row's `allergyLabel`, and a bare ratio is served with the cue the note names before it ("BP 150/95")
 * or not at all — exactly as `groundEntitiesInNote` reads the same note on the live path.
 */
import {
  locateMention,
  normalizeEntityText,
  sanitizeLiveEntities,
  type EntityHygieneConfig,
  type EntityHygieneOptions,
} from '../live-documentation/realtime/entity-hygiene';
import { finalNoteSections } from '../summary/final-note-sections';
import type { KeyFindingDto } from './dto/key-finding.dto';

export interface KeyFindingSectionSpan {
  sectionKey: string;
  start: number;
  end: number;
}

export interface BuildKeyFindingsOptions extends EntityHygieneConfig, Pick<EntityHygieneOptions, 'latinScriptOnly'> {
  /** The note's located sections; derived from `content`'s headings when absent. */
  sections?: readonly KeyFindingSectionSpan[];
}

export function buildKeyFindings(
  entities: ReadonlyArray<{ text: string; type: string }>,
  content: string,
  options: BuildKeyFindingsOptions = {},
): KeyFindingDto[] {
  const note = content ?? '';
  const { sections: givenSections, ...hygiene } = options;
  const cleaned = sanitizeLiveEntities(
    entities.map((entity) => ({ text: entity.text, type: entity.type })),
    { contextText: note, ...hygiene },
  );
  const sections: readonly KeyFindingSectionSpan[] = givenSections ?? finalNoteSections(note) ?? [];
  return cleaned.map((entity) => {
    // A same-text variant the note carries ("4 weeks" for "four weeks") is the surface form served.
    const norm = normalizeEntityText(entity.text);
    const carried = locateMention(note, entity.text)
      ? entity.text
      : (entities.find((other) => normalizeEntityText(other.text) === norm && locateMention(note, other.text))?.text ?? entity.text);
    const text = carried.trim();
    const finding: KeyFindingDto = { text, type: entity.type };
    const at = locateMention(note, text);
    if (!at) return finding;
    finding.start = at.start;
    finding.end = at.end;
    const section = sections.find((span) => at.start >= span.start && at.start < span.end);
    if (section) finding.sectionKey = section.sectionKey;
    return finding;
  });
}
