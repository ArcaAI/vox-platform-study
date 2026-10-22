import type { FactKind, FactLedgerV1, LedgerFact } from './fact-ledger.schema';
import { normaliseFactKind } from './fact-ledger-normalise';
import { isQuestionStatement } from './fact-statement-question';

/** Recorded on every ENCOUNTER_RECAP version (`metaData.renderer`). */
export const ENCOUNTER_RECAP_RENDERER = 'recap.v2';

/** The `schema` of the stored recap body (and `metaData.schema`). */
export const ENCOUNTER_RECAP_SCHEMA = 'hope.encounter_recap.v2';

export type RecapSectionKey = 'reason' | 'findings' | 'medicines' | 'sent_for' | 'since_then' | 'still_open';

export interface RecapCitation {
  itemId: string;
  versionNumber: number;
  /** What the extractor saw: `S<segmentSeq>` or `A<n>`. */
  label: string;
  kind: 'segment' | 'attachment';
  /** Recording-timeline start of a cited segment. */
  t0Ms?: number;
}

export interface RecapLine {
  /** One active fact statement, verbatim. */
  text: string;
  citations: RecapCitation[];
}

export interface RecapSection {
  key: RecapSectionKey;
  label: string;
  lines: RecapLine[];
}

/** The stored ENCOUNTER_RECAP body. Consumers map sections by `key`, never by position. */
export interface EncounterRecapV2 {
  schema: typeof ENCOUNTER_RECAP_SCHEMA;
  sections: RecapSection[];
}

/** Most lines one recap section shows; the ledger keeps every fact, the recap is a glance. */
export const RECAP_MAX_LINES_PER_SECTION = 6;

/** A reading the extractor may have filed under another kind: a BP pair, or a named vital sign. */
const VITAL_KEY = /^(?:other:|history:|exam:)?(?:bp|blood_pressure|pulse|heart_rate|hr|spo2|oxygen|temperature|temp|respiratory_rate|rr|weight|bmi)(?:$|[:_])/;
const BP_PAIR = /\b\d{2,3}\s*(?:\/|over)\s*\d{2,3}\b/i;
/** A key naming the examination side of the record: `exam:murmur`, `vital:pulse`, `result:ecg`. */
const FINDING_KEY = /^(?:exam|examination|vitals?|results?|labs?)(?:$|[:_])/;
/** What an examiner says about the body — not what a patient reports (those stay Reason). */
const EXAM_PHRASE =
  /\b(?:heart sounds?|murmurs?|chest is clear|clear on both sides|lungs? (?:are )?clear|air entry|crepitations?|wheez(?:e|ing)|auscultat\w*|o?edema|swelling in (?:the |your )?(?:legs?|ankles?|feet)|abdomen (?:is )?(?:soft|tender)|jvp|jugular|on examination)\b/i;
/** An imperative that tells the patient how to take something: "Take it after breakfast". */
const ADMINISTRATION = /^\s*(?:please\s+)?(?:take|swallow|use|apply|have|chew|dissolve)\b/i;
/** What makes a "take/have …" statement an order after all: a test, a scan, a sample, a referral. */
const ORDER_NOUNS = /\b(?:ecg|ekg|echo|x-?ray|scan|mri|ct|ultrasound|test|tests|blood|sample|urine|swab|biopsy|hba1c|troponin|referral|refer|appointment)\b/i;

/**
 * The six fixed sections, in order. Lines keep transcript order, except that the working
 * impression (`diagnosis`) is placed after the vitals, exam and results it rests on. `since_then` takes no kinds: it holds any
 * fact cited only by uploaded transcripts that arrived after the encounter ended, whatever its
 * kind. Kinds listed nowhere (negation, other) are not part of the recap.
 */
const SECTIONS: ReadonlyArray<{ key: RecapSectionKey; label: string; kinds: ReadonlyArray<FactKind> }> = [
  { key: 'reason', label: 'Reason', kinds: ['complaint', 'history'] },
  { key: 'findings', label: 'Findings', kinds: ['vital', 'exam', 'result', 'diagnosis'] },
  { key: 'medicines', label: 'Medicines', kinds: ['medication', 'dose_change', 'allergy'] },
  { key: 'sent_for', label: 'Sent for', kinds: ['order'] },
  { key: 'since_then', label: 'Since then', kinds: [] },
  { key: 'still_open', label: 'Still open', kinds: ['plan', 'follow_up', 'red_flag'] },
];

/**
 * Render an encounter recap from its ledger: each ACTIVE fact, verbatim, with the items it cites,
 * under the six fixed sections (empty ones kept with `lines: []`).
 *
 * A pure template — no model call, no I/O, no clock. Display-only: a recap is never a note input.
 *
 * TASK-1092 NL (owner directive 2026-10-22: "For English transcription, we accept the Malayalam-mixed
 * text as a model limitation. Do NOT filter any words."): every statement is shown as the ledger states
 * it, whatever its script. The r17 / w5b rule that left a mostly non-Latin fact out (`omitted`,
 * `non_latin_script`) or re-wrote a medicine from its key in English words is retired.
 */
export function renderEncounterRecap(ledger: FactLedgerV1): EncounterRecapV2 {
  const seen = new Set<string>();
  const citationsById = new Map<string, RecapCitation>();
  const late = new Set<string>();
  for (const source of ledger.sources) {
    citationsById.set(source.segmentId, {
      itemId: source.segmentId,
      versionNumber: source.versionNumber,
      label: source.label,
      kind: 'segment',
      ...(typeof source.t0Ms === 'number' ? { t0Ms: source.t0Ms } : {}),
    });
  }
  for (const source of ledger.attachmentSources) {
    citationsById.set(source.itemId, { itemId: source.itemId, versionNumber: source.versionNumber, label: source.label, kind: 'attachment' });
    if (source.arrivedAfterEncounterEnd) late.add(source.itemId);
  }

  const sections: RecapSection[] = SECTIONS.map((section) => ({ key: section.key, label: section.label, lines: [] }));
  const byKey = new Map(sections.map((section) => [section.key, section]));

  for (const fact of [...ledger.facts].sort(byKindGroup)) {
    if (fact.supersededBy) continue;
    const text = fact.statement;
    // TASK-1092 w6c (X8) — a question the clinician asked states nothing: never a reason, a finding or any line.
    if (isQuestionStatement(text)) continue;
    const key = sectionFor(fact, late);
    if (!key) continue;
    const dedupe = `${key}|${text.toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '')}`;
    const keyed = fact.key.includes(':') ? `${key}|k|${fact.key.toLowerCase()}` : null;
    if (seen.has(dedupe) || (keyed && seen.has(keyed))) continue;
    seen.add(dedupe);
    if (keyed) seen.add(keyed);
    if (byKey.get(key)!.lines.length >= RECAP_MAX_LINES_PER_SECTION) continue;
    const citations = fact.citations
      .map((id) => citationsById.get(id))
      .filter((citation): citation is RecapCitation => Boolean(citation))
      .sort(compareCitations);
    byKey.get(key)!.lines.push({ text, citations });
  }

  return { schema: ENCOUNTER_RECAP_SCHEMA, sections };
}

/** The derived plain text for the console: one `## Label` block per section, in order. */
export function renderRecapText(recap: EncounterRecapV2): string {
  return recap.sections
    .map((section) => {
      const lines = section.lines.length > 0 ? section.lines.map(lineText) : ['- None'];
      return [`## ${section.label}`, ...lines].join('\n');
    })
    .join('\n\n');
}

function lineText(line: RecapLine): string {
  const labels = [...new Set(line.citations.map((citation) => citation.label))];
  return `- ${line.text}${labels.length > 0 ? ` [${labels.join(', ')}]` : ''}`;
}

/** Only `diagnosis` trails its section's other kinds; every other fact keeps transcript order. */
function byKindGroup(a: LedgerFact, b: LedgerFact): number {
  const isDiagnosis = (fact: LedgerFact) => normaliseFactKind(fact.key, fact.kind) === 'diagnosis';
  return Number(isDiagnosis(a)) - Number(isDiagnosis(b));
}

function sectionFor(fact: LedgerFact, late: ReadonlySet<string>): RecapSectionKey | null {
  if (fact.citations.length > 0 && fact.citations.every((id) => late.has(id))) return 'since_then';
  // The kind as the key's prefix names it: a ledger stored before the extractor's drift was
  // repaired (`medication:metformin` with kind `history`) still renders under the right heading.
  const kind = normaliseFactKind(fact.key, fact.kind);
  // A vital the extractor filed as other/history still belongs under Findings.
  if ((kind === 'other' || kind === 'history') && isVitalReading(fact)) return 'findings';
  // TASK-1092 w5b (F7): so does an examination finding it filed as other / negation ("no murmur").
  if ((kind === 'other' || kind === 'negation') && isExamFinding(fact)) return 'findings';
  // An administration instruction ("Take it after breakfast") is advice about a medicine, not an order.
  if (kind === 'order' && ADMINISTRATION.test(fact.statement) && !ORDER_NOUNS.test(fact.statement)) return 'medicines';
  return SECTIONS.find((section) => section.kinds.includes(kind))?.key ?? null;
}

/** Segments before attachments, then numerically by label. */
function compareCitations(a: RecapCitation, b: RecapCitation): number {
  if (a.kind !== b.kind) return a.kind === 'segment' ? -1 : 1;
  return Number(a.label.slice(1)) - Number(b.label.slice(1));
}

function isExamFinding(fact: LedgerFact): boolean {
  return FINDING_KEY.test(fact.key.toLowerCase()) || EXAM_PHRASE.test(fact.statement);
}

function isVitalReading(fact: LedgerFact): boolean {
  if (VITAL_KEY.test(fact.key.toLowerCase())) return true;
  return BP_PAIR.test(fact.statement) || fact.numbers.some((n) => /^\d{2,3}\/\d{2,3}$/.test(n.value));
}
