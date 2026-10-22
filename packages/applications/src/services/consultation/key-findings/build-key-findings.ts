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
import { normalizeEntityText, sanitizeLiveEntities, type EntityHygieneConfig } from '../live-documentation/realtime/entity-hygiene';
import { finalNoteSections } from '../summary/final-note-sections';
import type { KeyFindingDto } from './dto/key-finding.dto';
import { locateAsserted, onlyNegatedIn } from './negated-mentions';

export interface KeyFindingSectionSpan {
  sectionKey: string;
  start: number;
  end: number;
}

export interface BuildKeyFindingsOptions extends EntityHygieneConfig {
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
  // TASK-1092 w6c (R20-9) — a lexicon (drug) term is never dropped for a negation; any other mention
  // the note only ever denies ("no signs of a heart attack") is no finding.
  const lexicon = new Set((hygiene.labelRules ?? []).flatMap((rule) => rule.terms.map(normalizeEntityText)));
  const cleaned = sanitizeLiveEntities(
    entities.map((entity) => ({ text: entity.text, type: entity.type })),
    { contextText: note, ...hygiene },
  ).filter((entity) => lexicon.has(normalizeEntityText(entity.text)) || !onlyNegatedIn(note, entity.text));
  const sections: readonly KeyFindingSectionSpan[] = givenSections ?? finalNoteSections(note) ?? [];
  return cleaned.map((entity) => {
    // A same-text variant the note carries ("4 weeks" for "four weeks") is the surface form served.
    const norm = normalizeEntityText(entity.text);
    const carried = locateAsserted(note, entity.text)
      ? entity.text
      : (entities.find((other) => normalizeEntityText(other.text) === norm && locateAsserted(note, other.text))?.text ?? entity.text);
    const text = carried.trim();
    const finding: KeyFindingDto = { text, type: entity.type };
    const at = locateAsserted(note, text);
    if (!at) return finding;
    finding.start = at.start;
    finding.end = at.end;
    const section = sections.find((span) => at.start >= span.start && at.start < span.end);
    if (section) finding.sectionKey = section.sectionKey;
    return finding;
  });
}
