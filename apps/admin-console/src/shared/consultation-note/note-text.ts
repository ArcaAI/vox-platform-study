/** How a stored note's text is read: shared by the session detail and the consultation review. */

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

/** A note's readable text: a JSON note unwrapped, anything else as it is. */
export function noteBodyText(content: string): string {
  return jsonText(content) ?? content;
}
