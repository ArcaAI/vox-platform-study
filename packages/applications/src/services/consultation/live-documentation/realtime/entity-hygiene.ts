/**
 * TASK-1073 — deterministic hygiene for the entities / findings the live lane publishes.
 *
 * Three defects reached the clinician's Key Findings from the same two producers (the NER
 * extraction tool and the LLM findings node): a whole note sentence as the "entity" text, repeated;
 * the same mention under case/space/punctuation variants; and a drug surfaced under a disease label.
 *
 *  - SPAN CAP — a span longer than {@link MAX_ENTITY_SPAN_CHARS} characters or
 *    {@link MAX_ENTITY_SPAN_WORDS} words is a sentence, not a mention: it cannot be a highlight and
 *    is dropped, never truncated (truncating would invent a different claim). The caps are
 *    structural bounds on what "a mention" is, not clinical policy; callers may override per call.
 *  - DEDUPE — per label, on a normalised surface form (case, whitespace, edge punctuation); first wins.
 *  - LABEL SANITY — {@link LabelRule}s are CONFIG: the caller supplies the term list and the
 *    labels it applies to (from the tenant's taxonomy / lexicon). This module owns no drug list and
 *    no label names; with no rules it never changes a label.
 */
import type { LiveSummaryEntityDto } from '../dto';

export const MAX_ENTITY_SPAN_CHARS = 80;
export const MAX_ENTITY_SPAN_WORDS = 8;

/** Move a mention whose normalised text is in `terms` from a label in `from` (any, when absent) to `to`. */
export interface LabelRule {
  terms: readonly string[];
  from?: readonly string[];
  to: string;
}

export interface EntityHygieneOptions {
  maxChars?: number;
  maxWords?: number;
  labelRules?: readonly LabelRule[];
}

/** Lower-case, collapse whitespace, trim surrounding punctuation. */
export function normalizeEntityText(text: string): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?"'()[\]-]+|[\s.,;:!?"'()[\]-]+$/g, '');
}

export function entityDedupeKey(entity: { text: string; type: string }): string {
  return `${normalizeEntityText(entity.text)}\0${(entity.type ?? '').trim().toLowerCase()}`;
}

export function sanitizeLiveEntities<T extends Pick<LiveSummaryEntityDto, 'text' | 'type'>>(entities: readonly T[], options: EntityHygieneOptions = {}): T[] {
  const maxChars = options.maxChars ?? MAX_ENTITY_SPAN_CHARS;
  const maxWords = options.maxWords ?? MAX_ENTITY_SPAN_WORDS;
  const rules = (options.labelRules ?? []).map((rule) => ({
    terms: new Set(rule.terms.map(normalizeEntityText)),
    from: rule.from ? new Set(rule.from.map((label) => label.trim().toLowerCase())) : null,
    to: rule.to,
  }));

  const seen = new Set<string>();
  const out: T[] = [];
  for (const entity of entities) {
    const text = (entity.text ?? '').trim();
    if (!text || !entity.type?.trim()) continue;
    if (text.length > maxChars || text.split(/\s+/).length > maxWords) continue;

    const norm = normalizeEntityText(text);
    const rule = rules.find((r) => r.terms.has(norm) && (!r.from || r.from.has(entity.type.trim().toLowerCase())));
    const next = rule && rule.to !== entity.type ? { ...entity, type: rule.to } : entity;

    const key = entityDedupeKey(next);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out;
}
