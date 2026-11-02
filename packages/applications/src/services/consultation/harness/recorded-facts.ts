import { ContextItemType, type ContextItemRepository } from '@arcaai/domains';

import { isGuardrailExcludedItem } from '../../guardrail-notice/guardrail-item-exclusion';
import {
  CLIENT_VITALS_KIND_KEY,
  formatClientVitalsForPrompt,
  type ClientVitalsPayload,
  type ContextItemDecrypt,
} from '../context/client-clinical-context';
import { parseStoredLedger, type FactLedgerV1, type LedgerFact } from '../fact-ledger/fact-ledger.schema';
import { isQuestionStatement } from '../fact-ledger/fact-statement-question';
import { allergyLineIsClear, hasEvidence, medicationLineIsClear, type FactLineEvidence } from '../note-composition/fact-line-clarity';
import { cutOffLineId } from '../note-composition/cut-off-line';
import {
  allergenName,
  groupAllergies,
  groupMedicationLines,
  isUndosedStatement,
  type MedicationLine,
  type SubstanceGroup,
} from '../note-composition/medication-currency';
import { latestReadings, readingsStatedIn, type StatedReading } from '../note-composition/stated-vitals';
import { splitHeadedNote } from '../summary/final-note-sections';

/**
 * "Today's Recorded Facts": a block appended to every final note listing the vitals, allergies and
 * medications this visit's encounter fact ledgers record, each cited to the transcript line it
 * came from. Code builds it after the model has written (and repaired) the note, so a fact the
 * model dropped or garbled is still in front of the clinician, and the model can neither add to
 * the block nor take anything out of it.
 *
 * Nothing enters the block that is not in a ledger, and a fact whose cited line has been edited
 * or removed since the ledger was built is left out rather than shown stale. A vital is read off
 * its cited transcript line by the same deterministic parser the note composer uses, each vital
 * from the latest encounter of the visit that states it; when the line states no readable reading of
 * a vital the ledger records there (the ASR garbled it), the ledger's statement of it is read
 * instead, cited to that line — only when every number of that reading is on the line. A ledger
 * "vital" whose line states no reading (an ECG, "BP fine") is not one.
 *
 * One line per medication and per allergen (`medication-currency`): the visit's latest statement of
 * a drug is current, and any earlier statement of it stays on that line as "previously: … [cite]",
 * so a superseded dose is never listed beside the current one as its equal. A statement about a drug
 * that carries no dose (an adherence remark) is kept on that drug's line as "note: … [cite]", so
 * each drug is listed once.
 *
 * TASK-1077: the block is the CURRENT encounter's — a vital, allergy or drug whose latest statement is
 * an earlier encounter's is listed under an "Earlier today (Encounter N):" line after it, never as this
 * visit's (e2e r6 L2 enc 2 listed encounter 1's BP and allergy as its own). A fact citing only the last
 * line of its encounter that Stop cut off (`cut-off-line`) is not listed (L3 B: "metformin increased to
 * 1.5").
 *
 * TASK-1079 r11: a later encounter's own measured vitals — the set the clinic sent at its `open`
 * ({@link loadOpenVitals}) — are listed for the current visit on a line naming that source. They are
 * no ledger fact, and e2e r11 encounter 2 (BP 142/90 · HR 78 sent at its open) stored a note with
 * them in no part of it: the model wrote "Not discussed" under the examination, and this block showed
 * only encounter 1's spoken 150/95. A vital the current encounter's transcript states supersedes the
 * clinic's; a first encounter's set keeps the note composer's rule (the clinic's record, not listed).
 *
 * TASK-1092 NL (owner directive 2026-10-22: "For English transcription, we accept the Malayalam-mixed
 * text as a model limitation. Do NOT filter any words."): a statement is listed as the ledger states it,
 * whatever its script — `- metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്… [S16 E1]` included. The w5b rule (N-R19-1)
 * that left a mostly non-Latin statement out, or swapped in an English one, is retired.
 */

export const RECORDED_FACTS_HEADING = "Today's Recorded Facts";

// TASK-1119 AC-12 — code assembles the block; a model extracted its lines from the ASR transcript.
const SUBTITLE = "Listed by code from a model's extraction of this visit's transcript — verify before signing.";
const UNCLEAR_LEAD = 'Unclear, check the recording:';
const HEADING_KEY = titleKey(RECORDED_FACTS_HEADING);

const MEDICATION_KINDS: ReadonlySet<LedgerFact['kind']> = new Set(['medication', 'dose_change']);
const VITAL_ORDER = ['BP', 'HR', 'RR', 'Temp', 'SpO2', 'Weight'] as const;
type VitalName = (typeof VITAL_ORDER)[number];

const WEIGHT = /(?<![a-z])(?:weight|wt)(?![a-z])[^.;!?\d]{0,30}?(\d{2,3}(?:\.\d)?)\s*(kgs?|kilograms?|kilos?|lbs?|pounds?)(?![a-z])/;

/** One encounter's ledger, with its transcript items as they are NOW (id → current version and text). */
export interface RecordedFactsEncounter {
  ledger: FactLedgerV1;
  current: ReadonlyMap<string, { versionNumber: number; text: string | null }>;
}

interface Reading {
  vital: VitalName;
  text: string;
  label: string;
}

/** The vitals set the clinic sent at an encounter's `open`, rendered as every prompt renders it. */
export interface OpenVitals {
  encounterSeq: number;
  /** `BP 142/90 mmHg · HR 78 bpm` ({@link formatClientVitalsForPrompt}'s reading line). */
  text: string;
}

/**
 * The block, or `null` when the ledgers record no vital, allergy or medication and no open vitals of
 * the current encounter are listed. `currentEncounterSeq` is the encounter the note is for (the latest
 * ledger's when absent).
 */
export function renderRecordedFacts(
  encounters: readonly RecordedFactsEncounter[],
  currentEncounterSeq?: number | null,
  openVitals?: OpenVitals | null,
  evidenceRead?: FactLineEvidence | null,
): string | null {
  const evidence = evidenceRead && hasEvidence(evidenceRead) ? evidenceRead : null;
  const ordered = [...encounters].sort((a, b) => a.ledger.encounterSeq - b.ledger.encounterSeq);
  const superseded = supersededFactIds(ordered);
  const current = currentEncounterSeq ?? Math.max(0, ...ordered.map((encounter) => encounter.ledger.encounterSeq));
  const cutOff = cutOffIds(ordered);

  const vitals = visitVitals(ordered);
  const allergyFacts: BlockFact[] = [];
  const medicationFacts: BlockFact[] = [];
  for (const encounter of ordered) {
    const positions = sourcePositions(encounter.ledger);
    for (const fact of encounter.ledger.facts) {
      if (superseded.has(fact.factId) || !isCurrent(fact, encounter)) continue;
      if (fact.citations.length > 0 && fact.citations.every((id) => cutOff.has(id))) continue;
      // TASK-1094 R3-A — a negation is an allergy fact only when it SAYS so ("No known drug allergies"),
      // never because the ledger keyed it there (e2e r2: "No stomach upset" listed under Allergies).
      const isAllergy =
        fact.kind === 'allergy' || (fact.kind === 'negation' && fact.key.toLowerCase().startsWith('allerg') && ALLERGY_WORDING.test(fact.statement));
      if (!isAllergy && !MEDICATION_KINDS.has(fact.kind)) continue;
      // TASK-1092 X8 — a remark about a drug is cited to the line(s) that SAY it; an answer is no remark.
      const citations = MEDICATION_KINDS.has(fact.kind) ? remarkCitations(fact, encounter) : [...fact.citations];
      if (citations === null) continue;
      const entry: BlockFact = {
        fact,
        encounterSeq: encounter.ledger.encounterSeq,
        position: Math.min(...citations.map((id) => positions.get(id) ?? Number.MAX_SAFE_INTEGER)),
        labels: citationLabels({ ...fact, citations }, encounter.ledger),
        citedLines: citations.flatMap((id) => encounter.current.get(id)?.text ?? []),
      };
      if (isAllergy) allergyFacts.push(entry);
      else medicationFacts.push(entry);
    }
  }

  // Each line belongs to the encounter of its CURRENT statement; anything before the current encounter
  // is an earlier encounter's.
  const parts = new Map<number, BlockPart>();
  const part = (seq: number) => {
    const key = seq >= current ? current : seq;
    if (!parts.has(key)) parts.set(key, { vitals: [], allergies: [], medications: [], unclear: [] });
    return parts.get(key)!;
  };
  for (const reading of vitals) part(readingSeq(reading, current)).vitals.push(reading);
  const clinic = clinicReadings(openVitals, current, vitals);
  if (clinic) part(current).clinic = clinic;
  for (const group of groupAllergies(allergyFacts)) {
    const line = groupLine(group, 'also recorded');
    if (!line) continue;
    const clear = !evidence || allergyLineIsClear(group.current.flatMap((entry) => entry.citedLines));
    part(group.current[0]!.encounterSeq)[clear ? 'allergies' : 'unclear'].push(line);
  }
  for (const group of groupMedicationLines(medicationFacts)) {
    const line = groupLine(group, 'previously');
    if (!line) continue;
    const head = group.current[0]!;
    const clear =
      !evidence ||
      medicationLineIsClear(
        head.fact.statement,
        group.current.flatMap((entry) => entry.citedLines),
        evidence,
      );
    part(head.encounterSeq)[clear ? 'medications' : 'unclear'].push(line);
  }
  if (parts.size === 0) return null;

  const render = (facts: BlockPart) => [
    ...(facts.vitals.length > 0 ? [`Vitals: ${facts.vitals.map((reading) => `${reading.text} [${reading.label}]`).join(' · ')}`] : []),
    ...(facts.clinic ? [`${CLINIC_VITALS_LEAD}${facts.clinic}`] : []),
    ...(facts.allergies.length > 0 ? ['Allergies:', ...facts.allergies] : []),
    ...(facts.medications.length > 0 ? ['Medications:', ...facts.medications] : []),
    ...(facts.unclear.length > 0 ? [UNCLEAR_LEAD, ...facts.unclear] : []),
  ];
  const lines = [`## ${RECORDED_FACTS_HEADING}`, SUBTITLE];
  if (parts.has(current)) lines.push(...render(parts.get(current)!));
  for (const seq of [...parts.keys()].filter((seq) => seq !== current).sort((a, b) => a - b)) {
    lines.push(`Earlier today (Encounter ${seq}):`, ...render(parts.get(seq)!));
  }
  return lines.join('\n');
}

interface BlockPart {
  vitals: Reading[];
  clinic?: string;
  allergies: string[];
  medications: string[];
  /** TASK-1119 AC-11 — allergy and medication lines that cannot be confirmed, each with its citation. */
  unclear: string[];
}

const CLINIC_VITALS_LEAD = "Vitals sent by the clinic at this visit's start: ";

/** The reading-line prefixes {@link formatClientVitalsForPrompt} writes, as the vital each one is. */
const CLINIC_VITAL_PREFIX: ReadonlyArray<[string, VitalName]> = [
  ['BP ', 'BP'],
  ['HR ', 'HR'],
  ['RR ', 'RR'],
  ['Temp ', 'Temp'],
  ['SpO2 ', 'SpO2'],
  ['Wt ', 'Weight'],
];

/**
 * TASK-1079 r11 — the clinic's open vitals the block lists for the current encounter: only a set stored
 * at the current encounter (TASK-1119 AC-1: a first encounter's too; {@link loadOpenVitals} has already
 * left out a set dated before the visit), without a vital the current encounter's transcript states, and
 * without its `recorded …` stamp. `null` when nothing is left.
 */
function clinicReadings(openVitals: OpenVitals | null | undefined, current: number, vitals: readonly Reading[]): string | null {
  if (!openVitals || openVitals.encounterSeq !== current) return null;
  const spoken = new Set(vitals.filter((reading) => readingSeq(reading, current) === current).map((reading) => reading.vital));
  const kept = openVitals.text
    .split(' · ')
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith('recorded '))
    .filter((part) => {
      const vital = CLINIC_VITAL_PREFIX.find(([prefix]) => part.startsWith(prefix))?.[1];
      return !vital || !spoken.has(vital);
    });
  return kept.length > 0 ? kept.join(' · ') : null;
}

/**
 * TASK-1079 r11 — the vitals set the clinic sent at an encounter's `open` (the latest `vitals` item, and
 * the encounter it was stored on), or `null`: no item, no encounter, an unreadable body, no reading, or
 * a set `recorded` more than a day before the day it was sent (the clinic's earlier record, never this visit's).
 */
export async function loadOpenVitals(
  repository: Pick<ContextItemRepository, 'findLatestByKindKey'>,
  decrypt: ContextItemDecrypt,
  consultationId: string,
): Promise<OpenVitals | null> {
  const item = await repository.findLatestByKindKey(consultationId, CLIENT_VITALS_KIND_KEY);
  if (!item || typeof item.encounterSeq !== 'number') return null;
  let payload: unknown;
  try {
    payload = JSON.parse((await decrypt(item)) ?? '');
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const line = formatClientVitalsForPrompt(payload as ClientVitalsPayload)?.split('\n')[0];
  if (!line) return null;
  const recorded = / · recorded (\d{4}-\d{2}-\d{2})/.exec(line)?.[1];
  const sent = item.createdAt instanceof Date && !Number.isNaN(item.createdAt.getTime()) ? item.createdAt.toISOString().slice(0, 10) : null;
  // One day of slack, the composer's: the sent day is UTC, the recorded day the clinic's local one.
  if (recorded && sent && Date.parse(`${recorded}T00:00:00Z`) < Date.parse(`${sent}T00:00:00Z`) - 86_400_000) return null;
  return { encounterSeq: item.encounterSeq, text: line.replace(/ · recorded .*$/, '') };
}

/** The encounter a reading was stated in, read off its label (`S8 E1`); the current one when unlabelled. */
function readingSeq(reading: Reading, current: number): number {
  const tag = /\bE(\d+)\s*$/.exec(reading.label);
  return tag ? Number(tag[1]) : current;
}

/** TASK-1077 item 5 — each encounter's last line, when Stop cut it off and its text is at hand. */
function cutOffIds(encounters: readonly RecordedFactsEncounter[]): Set<string> {
  const ids = new Set<string>();
  for (const encounter of encounters) {
    const last = encounter.ledger.sources[encounter.ledger.sources.length - 1];
    if (!last || !encounter.current.get(last.segmentId)?.text) continue;
    const id = cutOffLineId(
      encounter.ledger.sources.map((source, index) => ({ id: source.segmentId, order: index, text: encounter.current.get(source.segmentId)?.text })),
    );
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * The note with any recorded-facts section removed (wherever it sits — a copy the model wrote
 * included) and `block` appended as its last section. Applying it twice changes nothing; an empty
 * note stays empty.
 */
export function withRecordedFacts(note: string, block: string | null): string {
  if (!note.trim()) return note;
  const spans = splitHeadedNote(note);
  let out = '';
  let cursor = 0;
  for (const [index, span] of spans.entries()) {
    if (!titleKey(span.title).startsWith(HEADING_KEY)) continue;
    out += note.slice(cursor, headingLineStart(note, span));
    cursor = index + 1 < spans.length ? headingLineStart(note, spans[index + 1]!) : note.length;
  }
  if (cursor === 0 && !block) return note;
  const kept = (out + note.slice(cursor)).trim();
  if (!kept) return note;
  return block ? `${kept}\n\n${block}` : kept;
}

/**
 * The visit's ledgers, encounter 1 through `throughEncounterSeq`, each with the current state of the
 * transcript items its vital, allergy and medication facts cite. Only cited items are decrypted.
 */
export async function loadRecordedFactsEncounters(
  repository: Pick<ContextItemRepository, 'findEncounterArtifact' | 'findSegments' | 'findTranscripts'>,
  decrypt: ContextItemDecrypt,
  consultationId: string,
  throughEncounterSeq: number,
): Promise<RecordedFactsEncounter[]> {
  const encounters: RecordedFactsEncounter[] = [];
  let transcripts: Awaited<ReturnType<ContextItemRepository['findTranscripts']>> | null = null;
  for (let seq = 1; seq <= throughEncounterSeq; seq++) {
    const item = await repository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, seq);
    if (!item) continue;
    const ledger = parseStoredLedger(await decrypt(item));
    if (!ledger) continue;
    const cited = new Set(ledger.facts.filter(isBlockFact).flatMap((fact) => fact.citations));
    if (cited.size === 0) continue;

    const items = [...(await repository.findSegments(consultationId, { encounterSeq: seq }))];
    if (ledger.attachmentSources.length > 0) {
      transcripts ??= await repository.findTranscripts(consultationId);
      items.push(...transcripts);
    }
    const current = new Map<string, { versionNumber: number; text: string | null }>();
    for (const entity of items) {
      if (!cited.has(entity.id) || isGuardrailExcludedItem(entity, new Set())) continue;
      current.set(entity.id, { versionNumber: entity.currentVersionNumber, text: (await decrypt(entity)) ?? null });
    }
    encounters.push({ ledger, current });
  }
  return encounters;
}

/**
 * The most labels one citation names (TASK-1068). A clinic that repeats an exchange has a fact cite
 * every repetition — eight labels for one sentence; the reader needs the first few. Mirrors the
 * harness's stored-note cap (`_MAX_STORED_CITATION_LABELS`). A rendering rule, not a setting.
 */
const MAX_CITATION_LABELS = 3;

interface BlockFact {
  fact: LedgerFact;
  encounterSeq: number;
  position: number;
  labels: string[];
  /** The text of the transcript lines it is listed with, as they are now. */
  citedLines: string[];
}

/** TASK-1094 R3-A — a statement that says it is about an allergy. */
const ALLERGY_WORDING = /\ballerg|\bnkda\b|\bnkfa\b|\banaphyla/i;
/** What was said, not what the block records: an answer word, a vocative or a hesitation opening it. */
const SPOKEN_LEAD = /^\s*(?:(?:(?:yes|yeah|yep|okay|ok|well|so|oh|um+|uh+|doctor|dr\.?|sir|madam)\b|no(?=\s*[,!.:;…—-]))[\s,!.:;…—-]*)+/i;
/** The patient's own voice: first person, an exclamation, a trailing-off ellipsis. */
const SPOKEN_VOICE = /\b(?:i|i'm|i've|me|my)\b|!|…|\.\.\./i;
/** A reaction an allergy statement names, in its clinical word. */
const REACTIONS: ReadonlyArray<[RegExp, string]> = [
  [/\brash(?:es)?\b/i, 'rash'],
  [/\bhives\b|\burticaria\b/i, 'urticaria'],
  [/\bitch\w*/i, 'itching'],
  [/\bswell\w*/i, 'swelling'],
  [/\banaphyla\w*/i, 'anaphylaxis'],
  [/\bwheez\w*|\bbreath\w*/i, 'breathlessness'],
  [/\bvomit\w*/i, 'vomiting'],
  [/\bdiarrh\w*/i, 'diarrhoea'],
];
const NOT_AN_ALLERGEN = new Set([
  'it',
  'that',
  'this',
  'them',
  'those',
  'these',
  'something',
  'anything',
  'medicine',
  'medicines',
  'drug',
  'drugs',
  'tablet',
  'tablets',
]);

/**
 * TASK-1094 R3-A — the ledger's statement as the block writes it: a clinical statement, never the words
 * that were said (e2e r2: "Yes! Penicillin, I get a rash…" under Allergies). An opening answer word or
 * vocative goes; "Please <do>" is the advice "Advised to <do>"; an allergy said in the patient's own
 * voice is written "<Allergen> allergy (<reaction>)". `null` when it cannot be written cleanly — an
 * allergy whose allergen cannot be named — and the fact is then left out rather than quoted.
 */
function clinicalStatement(fact: LedgerFact): string | null {
  const raw = fact.statement.trim();
  if (fact.kind === 'allergy' && SPOKEN_VOICE.test(raw)) {
    const allergen = allergenName(fact);
    if (!allergen || allergen.length < 3 || NOT_AN_ALLERGEN.has(allergen.toLowerCase())) return null;
    const reactions = [...new Set(REACTIONS.filter(([pattern]) => pattern.test(raw)).map(([, word]) => word))];
    const name = allergen.charAt(0).toUpperCase() + allergen.slice(1);
    return `${name} allergy${reactions.length > 0 ? ` (${reactions.join(', ')})` : ''}.`;
  }
  let text = raw
    .replace(SPOKEN_LEAD, '')
    .replace(/^["“'‘]+|["”'’]+$/g, '')
    .trim();
  text = text.replace(/^please[,]?\s+(?=[a-z])/i, 'Advised to ');
  if (!text) return null;
  // Written as the ledger states it unless a lead was taken off.
  return text === raw ? raw : text.charAt(0).toUpperCase() + text.slice(1);
}

/** One line per drug / allergen: the current statement, its notes, then the earlier ones, each cited. */
function groupLine(group: SubstanceGroup<BlockFact> | MedicationLine<BlockFact>, earlierLabel: string): string | null {
  const stated = (restatements: readonly BlockFact[]): string | null => {
    // Citations oldest first across the restatements of one statement.
    const labels = [...new Set([...restatements].reverse().flatMap((entry) => entry.labels))].slice(0, MAX_CITATION_LABELS);
    const statement = clinicalStatement(restatements[0]!.fact);
    return statement === null ? null : `${statement} [${labels.join(', ')}]`;
  };
  const current = stated(group.current);
  if (current === null) return null;
  const said = (list: ReadonlyArray<readonly BlockFact[]>) => list.map(stated).filter((line): line is string => line !== null);
  const noteLines = 'notes' in group ? said(group.notes) : [];
  const notes = noteLines.length > 0 ? ` — note: ${noteLines.join('; ')}` : '';
  // TASK-1075 item 5 — a statement citing only lines the current one cites is the SAME statement (the
  // ledger recorded one sentence twice, as a dose change and as a medication), never its earlier one.
  const currentLabels = new Set(group.current.flatMap((entry) => entry.labels));
  const shownEarlier = group.earlier.filter(
    (restatements) => !restatements.flatMap((entry) => entry.labels).every((label) => currentLabels.has(label)),
  );
  const earlierLines = said(shownEarlier);
  const earlier = earlierLines.length > 0 ? ` — ${earlierLabel}: ${earlierLines.join('; ')}` : '';
  return `- ${current}${notes}${earlier}`;
}

/** Transcript order of each cited source of a ledger (segments, then attachments). */
function sourcePositions(ledger: FactLedgerV1): Map<string, number> {
  return new Map([...sourceVersions(ledger).keys()].map((id, index) => [id, index] as const));
}

function isBlockFact(fact: LedgerFact): boolean {
  return fact.kind === 'vital' || fact.kind === 'allergy' || fact.kind === 'negation' || MEDICATION_KINDS.has(fact.kind);
}

/** Every fact a fact of the visit supersedes: within an encounter (`supersededBy`) and across them (`supersedes`). */
function supersededFactIds(encounters: readonly RecordedFactsEncounter[]): Set<string> {
  const ids = new Set<string>();
  for (const { ledger } of encounters) {
    for (const fact of ledger.facts) {
      if (fact.supersededBy) ids.add(fact.factId);
      for (const id of fact.supersedes ?? []) ids.add(id);
    }
  }
  return ids;
}

/** Version each cited item had when the ledger was built. */
function sourceVersions(ledger: FactLedgerV1): Map<string, { versionNumber: number; label: string }> {
  return new Map([
    ...ledger.sources.map(
      (source) => [source.segmentId, { versionNumber: source.versionNumber, label: `${source.label} E${ledger.encounterSeq}` }] as const,
    ),
    ...ledger.attachmentSources.map((source) => [source.itemId, { versionNumber: source.versionNumber, label: source.label }] as const),
  ]);
}

/** Every cited line still exists, unedited since the ledger was built. */
function isCurrent(fact: LedgerFact, encounter: RecordedFactsEncounter): boolean {
  const sources = sourceVersions(encounter.ledger);
  return fact.citations.every((id) => {
    const source = sources.get(id);
    const now = encounter.current.get(id);
    return !!source && !!now && now.versionNumber === source.versionNumber;
  });
}

/** A reply that opens with an affirmation or a refusal: the clinician answering the patient, not a remark about a drug. */
const REPLY_LEAD = /^\s*(?:(?:yes|yeah|yep|yup|sure|okay|ok|alright|of course|certainly|absolutely|correct|exactly)\b|no\s*[,.!])/i;
/**
 * TASK-1092 w3c (X8, round 18) — a safety / permission JUDGEMENT ("Aspirin is safe with Metformin …", "the
 * patient can take it with food", "it is fine to continue"): the clinician's answer to "is it safe?" /
 * "can I?", restated by the ledger without the "Yes" {@link REPLY_LEAD} looks for. Advice, never a remark
 * the patient made about the drug.
 */
const ANSWER_CLAIM =
  /\b(?:(?:is|are|was|were|it's|that's)\s+(?:not\s+)?(?:safe|unsafe|fine|okay|ok|alright|harmless)\b|safe\s+(?:to|with|for|alongside)\b|(?:can|could|may|should)\s+(?:safely\s+)?(?:take|taking|continue|keep|stop|have|use|eat|drink)\b|(?:okay|ok|fine)\s+to\b)/i;
/** The share of a remark's content words its cited line must say for the line to be where the remark came from. */
const REMARK_SUPPORT = 0.5;

/**
 * TASK-1092 X8 — the citations a medication fact is listed with, or `null` when it is not listed.
 *
 * A dosed or stopping statement is a medication statement and keeps its citations as the ledger gave
 * them. A statement with NO dose is a remark about the drug (a "note" on its line); it is listed only
 * when it is no reply (round 17 listed the clinician's "Yes, it is safe to continue…" as a note on
 * metformin) and only with the cited line(s) whose words it actually repeats — the aspirin note whose
 * words were line 80's cited line 79, the question. A remark no cited line says is left out rather than
 * shown with a cite that does not carry its quote.
 */
function remarkCitations(fact: LedgerFact, encounter: RecordedFactsEncounter): string[] | null {
  // TASK-1092 w5b (X8, round 19) — a question the clinician asked ("Did you take the aspirin this morning?")
  // states nothing about the drug: never a note on it, dosed or not.
  if (isQuestionStatement(fact.statement)) return null;
  if (!isUndosedStatement(fact.statement)) return [...fact.citations];
  if (REPLY_LEAD.test(fact.statement) || ANSWER_CLAIM.test(fact.statement)) return null;
  const wanted = contentWords(fact.statement);
  if (wanted.length === 0) return [...fact.citations];
  const supported = fact.citations.filter((id) => {
    const said = contentWords(encounter.current.get(id)?.text ?? '');
    return wanted.filter((word) => said.some((other) => sameWord(word, other))).length / wanted.length >= REMARK_SUPPORT;
  });
  return supported.length > 0 ? supported : null;
}

function contentWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 4),
    ),
  ];
}

/** Same word, allowing an inflection ("forgets" / "forget"): a shared four-letter stem. */
function sameWord(a: string, b: string): boolean {
  return a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5)) || a.startsWith(b) || b.startsWith(a);
}

function citationLabels(fact: LedgerFact, ledger: FactLedgerV1): string[] {
  const sources = sourceVersions(ledger);
  return fact.citations.map((id) => sources.get(id)?.label).filter((label): label is string => !!label);
}

/** The visit's vitals, each from the latest encounter whose cited transcript lines state it. */
function visitVitals(encounters: readonly RecordedFactsEncounter[]): Reading[] {
  const lines = encounters.map((encounter) => {
    const sources = sourceVersions(encounter.ledger);
    const seen = new Set<string>();
    const encounterLines: Array<{ label: string; text: string }> = [];
    const statements: StatedReading[] = [];
    for (const fact of encounter.ledger.facts) {
      if (fact.kind !== 'vital' || !isCurrent(fact, encounter)) continue;
      const cited = fact.citations.map((id) => encounter.current.get(id)?.text ?? '').join('\n');
      statements.push(
        ...readingsStatedIn([{ label: citationLabels(fact, encounter.ledger).join(', '), text: fact.statement }]).filter((reading) =>
          garbledIn(reading, cited),
        ),
      );
      for (const id of fact.citations) {
        const text = encounter.current.get(id)?.text;
        if (!text || seen.has(id)) continue;
        seen.add(id);
        encounterLines.push({ label: sources.get(id)!.label, text });
      }
    }
    // A vital the cited line states no readable reading of (the ASR garbled it) is read off the
    // ledger's statement of it, cited to the same line — only when every number of that reading is
    // on the line ({@link garbledIn}); a reading the line states wins.
    const read = readingsStatedIn(encounterLines);
    const readVitals = new Set(read.map((reading) => reading.vital));
    const fromStatements = statements.filter((reading) => !readVitals.has(reading.vital));
    return { seq: encounter.ledger.encounterSeq, lines: encounterLines, readings: [...read, ...fromStatements] };
  });

  const readings: Reading[] = latestReadings(lines).map((reading: StatedReading) => ({
    vital: reading.vital,
    text: reading.text,
    label: reading.label,
  }));
  const weight = latestWeight(lines);
  if (weight) readings.push(weight);
  return readings.sort((a, b) => VITAL_ORDER.indexOf(a.vital) - VITAL_ORDER.indexOf(b.vital));
}

/**
 * The cited line states the reading, garbled: each number of the reading is a digit run of the line
 * ("BP 150/94" on "…today is 150. 52/94…"). A line that states none of it ("your blood pressure is
 * fine") never lends a ledger reading the transcript's authority.
 */
function garbledIn(reading: StatedReading, line: string): boolean {
  const runs = new Set(line.match(/\d+(?:\.\d+)?/g) ?? []);
  const numbers = reading.text.match(/\d+(?:\.\d+)?/g) ?? [];
  return numbers.length > 0 && numbers.every((number) => runs.has(number));
}

function latestWeight(encounters: ReadonlyArray<{ seq: number; lines: ReadonlyArray<{ label: string; text: string }> }>): Reading | null {
  for (const encounter of [...encounters].sort((a, b) => b.seq - a.seq)) {
    for (const line of encounter.lines) {
      const match = WEIGHT.exec(line.text.toLowerCase().replace(/\s+/g, ' '));
      if (match) return { vital: 'Weight', text: `Weight ${match[1]} ${match[2]!.startsWith('k') ? 'kg' : 'lb'}`, label: line.label };
    }
  }
  return null;
}

function titleKey(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Where the heading line of `span` starts. */
function headingLineStart(note: string, span: { start: number; title: string }): number {
  return note.lastIndexOf('\n', note.lastIndexOf(span.title, span.start) - 1) + 1;
}
