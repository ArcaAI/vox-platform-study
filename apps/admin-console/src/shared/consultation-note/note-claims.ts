import { citationLabelsOf, stripCitationLabels } from '@arcaai/types';
import { BARE_LABEL, HEADING, LIST_MARKER, PLACEHOLDER, RULE, noteBodyText } from './note-text';

/**
 * TASK-1143 AC-18 — a note, read as claims that each name their source. A note's inline labels are
 * the primary source (`[S7 E1]` is consultation-wide segment 7); for a line with none, the provenance
 * may still hold evidence for words the line contains.
 */
export interface NoteClaim {
  id: string;
  text: string;
  /** `[S7 E1]` and `[S7]` both name segment 7. */
  segmentSeqs: number[];
  /** Labels that name something other than a segment, such as `A2` for an attachment. */
  otherSources: string[];
  /** A placeholder such as "Allergies: Not stated" says nothing that needs a source. */
  isClaim: boolean;
}

export interface NoteSection {
  heading: string | null;
  claims: NoteClaim[];
}

const SEGMENT_LABEL = /^S(\d+)/;
const OTHER_LABEL = /^[AR]\d+/;

const plainText = (line: string) => stripCitationLabels(line).replace(LIST_MARKER, '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();

export function parseNoteClaims(content: string | null | undefined): NoteSection[] {
  if (!content?.trim()) return [];
  const sections: NoteSection[] = [];
  const open = (heading: string | null) => {
    const section: NoteSection = { heading, claims: [] };
    sections.push(section);
    return section;
  };
  let current: NoteSection | null = null;
  let counter = 0;

  for (const raw of noteBodyText(content).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || RULE.test(line)) continue;
    if (HEADING.test(line)) {
      current = open(plainText(line.replace(/^#+/, '')));
      continue;
    }
    const text = plainText(line);
    if (!text) continue;
    if (BARE_LABEL.test(text)) {
      current = open(text.slice(0, -1));
      continue;
    }
    const labels = citationLabelsOf(line);
    (current ??= open(null)).claims.push({
      id: `claim-${(counter += 1)}`,
      text,
      segmentSeqs: labels.flatMap((label) => {
        const match = SEGMENT_LABEL.exec(label);
        return match ? [Number(match[1])] : [];
      }),
      otherSources: labels.flatMap((label) => OTHER_LABEL.exec(label)?.[0] ?? []),
      isClaim: !PLACEHOLDER.test(text),
    });
  }
  return sections.filter((section) => section.claims.length > 0 || section.heading !== null);
}
