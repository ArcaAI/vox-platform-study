/**
 * TASK-1183 OD-9 (owner decision 2026-11-24) — with citations off for the consultation, the live
 * running note a CLIENT receives carries no inline source labels.
 *
 * Applied at ONE point, the SSE relay of `consultation:live-summary:{id}` (and its late-join replay),
 * after every producer has published: the Redis snapshot, the persisted sections and the
 * `LIVE_SOAP_SNAPSHOT` row keep their labels, because the next flush continues from them and the
 * finalizer reads them. Offsets that point INTO the text (snapshot `entities` / `findings`,
 * `section.patch` `annotations`) are moved onto the stripped text; a span that lay wholly inside a
 * label is dropped.
 *
 * The removed spans are computed with the same two passes as {@link stripNoteCitations}
 * (`stripCitationLabels` after the `[S9, S34]` list rewrite), and the result is checked against it:
 * if they ever differ, the text is still stripped by `stripNoteCitations` and the offsets are
 * dropped, never guessed.
 */
import type { MessageEvent } from '@nestjs/common';
import { CITATION_LABEL_PATTERN } from '@arcaai/types';
import { catchError, from, map, of, switchMap, type Observable } from 'rxjs';
import { stripNoteCitations } from '../note-composition/note-switches';
import { PRE_SUMMARY_EVENT } from './realtime/dto/section-patch.dto';

const LIST_LABEL = '\\[[SAR]\\d+(?:\\s*,\\s*[SAR]\\d+)+(?:[ \\t][^\\]\\n]*)?\\]';
const TOKEN = `(?:${LIST_LABEL}|${CITATION_LABEL_PATTERN})`;
const LINE_START_RUN = new RegExp(`^([ \\t]*)(?:${TOKEN}[ \\t]*)+`, 'gm');
const INLINE = new RegExp(`[ \\t]*${TOKEN}`, 'g');

export interface CitationStripMap {
  /** The text without labels — identical to `stripNoteCitations(original)`. */
  text: string;
  /** An offset in the original text, as an offset in {@link text}. */
  at(offset: number): number;
}

/** The stripped text with an offset map, or `null` when the spans do not reproduce `stripNoteCitations`. */
export function citationStripMap(original: string): CitationStripMap | null {
  const spans: Array<[number, number]> = [];
  for (const match of original.matchAll(LINE_START_RUN)) {
    const start = (match.index ?? 0) + match[1].length;
    const end = (match.index ?? 0) + match[0].length;
    if (end > start) spans.push([start, end]);
  }
  const lineStart = [...spans];
  for (const match of original.matchAll(INLINE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!lineStart.some(([s, e]) => start < e && end > s)) spans.push([start, end]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let text = '';
  let cursor = 0;
  for (const [start, end] of spans) {
    text += original.slice(cursor, start);
    cursor = end;
  }
  text += original.slice(cursor);
  if (text !== stripNoteCitations(original)) return null;
  return {
    text,
    at: (offset) => offset - spans.reduce((removed, [start, end]) => removed + Math.max(0, Math.min(offset, end) - start), 0),
  };
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Spans (`start`/`end`) moved onto the stripped text; a span with nothing left is dropped. No map ⇒ offsets dropped. */
function remapSpans(spans: unknown, mapping: CitationStripMap | null): unknown {
  if (!Array.isArray(spans)) return spans;
  const out: unknown[] = [];
  for (const span of spans) {
    if (!isObject(span) || typeof span.start !== 'number' || typeof span.end !== 'number') {
      out.push(span);
      continue;
    }
    if (!mapping) {
      const { start: _start, end: _end, ...rest } = span;
      out.push(rest);
      continue;
    }
    const start = mapping.at(span.start);
    const end = mapping.at(span.end);
    if (end > start) out.push({ ...span, start, end });
  }
  return out;
}

function stripText(text: string): { text: string; mapping: CitationStripMap | null } {
  const mapping = citationStripMap(text);
  return { text: mapping ? mapping.text : stripNoteCitations(text), mapping };
}

/** One relayed frame without citation labels; anything not a note frame (or not JSON) is returned as is. */
export function stripLiveFrame(raw: string): string {
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    // swallow-ok: not a JSON frame (none of the note kinds) — relayed unchanged.
    return raw;
  }
  if (!isObject(frame)) return raw;
  let next: Json | null = null;
  if (frame.event === 'section.patch') {
    if (typeof frame.content === 'string') {
      const { text, mapping } = stripText(frame.content);
      next = { ...frame, content: text, annotations: remapSpans(frame.annotations, mapping) };
      if (frame.annotations === undefined) delete next.annotations;
    }
    if (typeof frame.appended === 'string') next = { ...(next ?? frame), appended: stripNoteCitations(frame.appended) };
  } else if (frame.event === PRE_SUMMARY_EVENT) {
    if (typeof frame.content === 'string') next = { ...frame, content: stripNoteCitations(frame.content) };
  } else if (frame.event === undefined && typeof frame.runningSummary === 'string') {
    const { text, mapping } = stripText(frame.runningSummary);
    next = { ...frame, runningSummary: text };
    for (const key of ['entities', 'findings'] as const) if (frame[key] !== undefined) next[key] = remapSpans(frame[key], mapping);
    if (Array.isArray(frame.sections)) {
      next.sections = frame.sections.map((section) =>
        isObject(section) && typeof section.content === 'string' ? { ...section, content: stripNoteCitations(section.content) } : section,
      );
    }
  }
  if (!next) return raw;
  const serialized = JSON.stringify(next);
  return serialized === JSON.stringify(frame) ? raw : serialized;
}

/**
 * The relay with the consultation's citation policy applied. `keepsCitations` resolves once per
 * subscription; on, unresolvable or failing ⇒ every frame untouched (the note as before the switch).
 */
export function withLiveCitationPolicy(source: Observable<MessageEvent>, keepsCitations: Promise<boolean>): Observable<MessageEvent> {
  return from(keepsCitations).pipe(
    // swallow-ok: a failed policy read keeps the citations (the documented default), never drops the stream.
    catchError(() => of(true)),
    switchMap((keeps) =>
      keeps
        ? source
        : source.pipe(map((event) => (typeof event.data === 'string' ? ({ ...event, data: stripLiveFrame(event.data) } as MessageEvent) : event))),
    ),
  );
}
