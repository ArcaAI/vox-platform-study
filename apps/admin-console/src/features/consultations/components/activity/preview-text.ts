import { stripCitationLabels } from '@arcaai/types';

/**
 * TASK-1079 C1 (D-5) — the text a timeline row previews in its two clamped lines.
 *
 * A note opens with a heading line and a blank line (`## Pre-summary\n\n- …`), so previewing the raw
 * content spent the clamp on the heading — which the row title already says — and on the blank line.
 * Here legacy / sectioned JSON is unwrapped first, then headings, horizontal rules, list markers and
 * citation labels are removed, blank lines collapse, and the first two content lines are kept.
 * Returns `null` when nothing readable is left.
 */
const PREVIEW_LINES = 2;

export const HEADING = /^#{1,6}(\s|$)/;
export const RULE = /^([-*_])(\s*\1){2,}$/;
export const LIST_MARKER = /^(?:[-*+•]|\d{1,3}[.)])\s+/;

/** The readable text of a JSON note: `{summary}`, `{sections:[{text}]}`, else its top-level strings. */
function jsonText(content: string): string | null {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.summary === 'string') return record.summary;
  let text: string;
  if (Array.isArray(record.sections)) {
    text = record.sections
      .map((section) => {
        if (!section || typeof section !== 'object') return '';
        const { text: sectionText, content: body } = section as { text?: unknown; content?: unknown };
        return typeof sectionText === 'string' ? sectionText : typeof body === 'string' ? body : '';
      })
      .join('\n');
  } else {
    text = Object.values(record)
      .filter((value): value is string => typeof value === 'string')
      .join('\n');
  }
  // Nothing readable in the object (e.g. `{"summary":5}`): preview the raw content instead.
  return text.trim() === '' ? null : text;
}

/** A bare "Heading:" line, a "Label: Not stated / Not discussed / None" placeholder, or a bare "Not discussed". */
export const BARE_LABEL = /^[^:]{1,80}:$/;
export const PLACEHOLDER = /^(?:[^:]{1,80}:\s*)?(?:not\s+(?:stated|discussed|documented|mentioned|recorded|reported|provided|applicable)|none|n\/a|nil)\.?$/i;

function cleanLine(line: string): string {
  let text = line.trim();
  if (HEADING.test(text) || RULE.test(text)) return '';
  text = text.replace(LIST_MARKER, '');
  text = text.replace(/\s+/g, ' ').trim();
  const plain = text.replace(/\*\*|__/g, '').trim();
  if (BARE_LABEL.test(plain) || PLACEHOLDER.test(plain)) return '';
  return text;
}

/** A note's readable text: a JSON note unwrapped, anything else as it is. */
export function noteBodyText(content: string): string {
  return jsonText(content) ?? content;
}

export function previewText(_kind: string, content: string | null | undefined): string | null {
  if (!content) return null;
  const source = stripCitationLabels(noteBodyText(content));
  const lines: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = cleanLine(raw);
    if (line) lines.push(line);
    if (lines.length === PREVIEW_LINES) break;
  }
  return lines.length > 0 ? lines.join('\n') : null;
}
