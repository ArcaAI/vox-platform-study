/**
 * TASK-1168 — the HOPE service ids, their labels and their detail-page hrefs. A plain module (no
 * `'use client'`) because the `(global)/ai-providers/hope/[service]` SERVER page validates the id:
 * a function exported from a client module cannot be called on the server.
 */
export const HOPE_SERVICE_IDS = ['stt', 'stt-worker', 'nlp', 'guardrail', 'tts'] as const;
export type HopeServiceId = (typeof HOPE_SERVICE_IDS)[number];

export const HOPE_SERVICE_LABEL: Readonly<Record<HopeServiceId, string>> = {
  stt: 'Speech-to-text',
  'stt-worker': 'Speech-to-text worker',
  nlp: 'NLP',
  guardrail: 'Guardrail',
  tts: 'Text-to-speech',
};

export function isHopeServiceId(value: string): value is HopeServiceId {
  return (HOPE_SERVICE_IDS as readonly string[]).includes(value);
}

/** The detail page a row opens. The worker has no page of its own: it is a card on Speech-to-text. */
export function hopeServiceHref(id: HopeServiceId): string {
  return `/ai-providers/hope/${id === 'stt-worker' ? 'stt' : id}`;
}
