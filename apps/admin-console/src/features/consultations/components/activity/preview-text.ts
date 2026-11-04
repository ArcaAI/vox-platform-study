import { stripCitationLabels } from '@arcaai/types';
import { BARE_LABEL, HEADING, LIST_MARKER, PLACEHOLDER, RULE, noteBodyText } from '@/shared/consultation-note/note-text';

export { noteBodyText };

/**
 * TASK-1079 C1 (D-5), TASK-1149 — the text a timeline row previews in its one clamped line.
 *
 * A note opens with a heading line and a blank line (`## Pre-summary\n\n- …`), so previewing the raw
 * content spent the clamp on the heading — which the row title already says — and on the blank line.
 * Here legacy / sectioned JSON is unwrapped first, then headings, horizontal rules, list markers and
 * citation labels are removed, blank lines collapse, and the first content line is kept.
 * Returns `null` when nothing readable is left.
 */
function cleanLine(line: string): string {
  let text = line.trim();
  if (HEADING.test(text) || RULE.test(text)) return '';
  text = text.replace(LIST_MARKER, '');
  text = text.replace(/\s+/g, ' ').trim();
  const plain = text.replace(/\*\*|__/g, '').trim();
  if (BARE_LABEL.test(plain) || PLACEHOLDER.test(plain)) return '';
  return text;
}

export function previewText(_kind: string, content: string | null | undefined): string | null {
  if (!content) return null;
  const source = stripCitationLabels(noteBodyText(content));
  for (const raw of source.split(/\r?\n/)) {
    const line = cleanLine(raw);
    if (line) return line;
  }
  return null;
}
