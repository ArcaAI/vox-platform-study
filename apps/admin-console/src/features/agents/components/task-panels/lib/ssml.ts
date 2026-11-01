/**
 * TASK-1114 W2 — a well-formedness check for the SSML editor, so malformed markup is caught before
 * a metered call. The TTS service stays the authority on what SSML it accepts.
 */
export interface SsmlCheck {
  ok: boolean;
  /** `1 break, 1 prosody` — the tags a valid document uses (empty when none). */
  summary: string;
  error?: string;
}

export function checkSsml(source: string): SsmlCheck {
  const text = source.trim();
  if (!text) return { ok: false, summary: '', error: 'Enter some SSML.' };
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const failure = doc.getElementsByTagName('parsererror')[0];
  if (failure) return { ok: false, summary: '', error: 'SSML is not well-formed XML. Check that every tag is closed.' };
  if (doc.documentElement.nodeName !== 'speak') return { ok: false, summary: '', error: 'SSML must be wrapped in a <speak> element.' };
  const counts = new Map<string, number>();
  for (const element of Array.from(doc.documentElement.getElementsByTagName('*')))
    counts.set(element.nodeName, (counts.get(element.nodeName) ?? 0) + 1);
  return { ok: true, summary: [...counts].map(([name, n]) => `${n} ${name}`).join(', ') };
}
