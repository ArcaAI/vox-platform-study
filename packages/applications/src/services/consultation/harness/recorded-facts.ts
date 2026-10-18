import { ContextItemType, type ContextItemRepository } from '@arcaai/domains';

import { isGuardrailExcludedItem } from '../../guardrail-notice/guardrail-item-exclusion';
import type { ContextItemDecrypt } from '../context/client-clinical-context';
import { parseStoredLedger, type FactLedgerV1, type LedgerFact } from '../fact-ledger/fact-ledger.schema';
import { groupAllergies, groupMedicationLines, type MedicationLine, type SubstanceGroup } from '../note-composition/medication-currency';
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
 */

export const RECORDED_FACTS_HEADING = "Today's Recorded Facts";

const SUBTITLE = "From this visit's transcript, compiled by code (not the AI) — verify before signing.";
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

/** The block, or `null` when the ledgers record no vital, allergy or medication. */
export function renderRecordedFacts(encounters: readonly RecordedFactsEncounter[]): string | null {
  const ordered = [...encounters].sort((a, b) => a.ledger.encounterSeq - b.ledger.encounterSeq);
  const superseded = supersededFactIds(ordered);

  const vitals = visitVitals(ordered);
  const allergyFacts: BlockFact[] = [];
  const medicationFacts: BlockFact[] = [];
  for (const encounter of ordered) {
    const positions = sourcePositions(encounter.ledger);
    for (const fact of encounter.ledger.facts) {
      if (superseded.has(fact.factId) || !isCurrent(fact, encounter)) continue;
      const entry: BlockFact = {
        fact,
        encounterSeq: encounter.ledger.encounterSeq,
        position: Math.min(...fact.citations.map((id) => positions.get(id) ?? Number.MAX_SAFE_INTEGER)),
        labels: citationLabels(fact, encounter.ledger),
      };
      if (fact.kind === 'allergy' || (fact.kind === 'negation' && fact.key.toLowerCase().startsWith('allerg'))) allergyFacts.push(entry);
      else if (MEDICATION_KINDS.has(fact.kind)) medicationFacts.push(entry);
    }
  }
  const allergies = groupAllergies(allergyFacts).map((group) => groupLine(group, 'also recorded'));
  const medications = groupMedicationLines(medicationFacts).map((group) => groupLine(group, 'previously'));

  if (vitals.length === 0 && allergies.length === 0 && medications.length === 0) return null;
  const lines = [`## ${RECORDED_FACTS_HEADING}`, SUBTITLE];
  if (vitals.length > 0) lines.push(`Vitals: ${vitals.map((reading) => `${reading.text} [${reading.label}]`).join(' · ')}`);
  if (allergies.length > 0) lines.push('Allergies:', ...allergies);
  if (medications.length > 0) lines.push('Medications:', ...medications);
  return lines.join('\n');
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
}

/** One line per drug / allergen: the current statement, its notes, then the earlier ones, each cited. */
function groupLine(group: SubstanceGroup<BlockFact> | MedicationLine<BlockFact>, earlierLabel: string): string {
  const stated = (restatements: readonly BlockFact[]) => {
    // Citations oldest first across the restatements of one statement.
    const labels = [...new Set([...restatements].reverse().flatMap((entry) => entry.labels))].slice(0, MAX_CITATION_LABELS);
    return `${restatements[0]!.fact.statement.trim()} [${labels.join(', ')}]`;
  };
  const notes = 'notes' in group && group.notes.length > 0 ? ` — note: ${group.notes.map(stated).join('; ')}` : '';
  // TASK-1075 item 5 — a statement citing only lines the current one cites is the SAME statement (the
  // ledger recorded one sentence twice, as a dose change and as a medication), never its earlier one.
  const currentLabels = new Set(group.current.flatMap((entry) => entry.labels));
  const shownEarlier = group.earlier.filter(
    (restatements) => !restatements.flatMap((entry) => entry.labels).every((label) => currentLabels.has(label)),
  );
  const earlier = shownEarlier.length > 0 ? ` — ${earlierLabel}: ${shownEarlier.map(stated).join('; ')}` : '';
  return `- ${stated(group.current)}${notes}${earlier}`;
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
