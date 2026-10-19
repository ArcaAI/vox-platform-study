import { drugStatements, medicationName } from '../note-composition/medication-currency';
import { numbersFromStatement } from './fact-ledger-normalise';
import type { FactKind, FactLedgerV1, LedgerFact } from './fact-ledger.schema';

/**
 * TASK-1079 r14 — a dose CLARIFICATION is never a dose change.
 *
 * e2e r14 encounter 1: the patient said "atorvastatin ten milligrams at night", the doctor asked "did
 * you say atorvastatin twenty?", the patient answered "No doctor, ten milligrams. Only ten.", and the
 * doctor confirmed "Fine, atorvastatin ten milligrams at night." The extractor returned the
 * confirmation as a `dose_change` "Atorvastatin increased to ten milligrams at night." — the wording of
 * its own instruction's example — and the note and Recorded Facts said the dose had been increased.
 *
 * Code decides it, from the transcript: a `dose_change` stands only when the lines it cites (or the two
 * lines just before them) word a change — increase, reduce, change, switch, start, stop… ("no change"
 * is not one) — and, when its statement claims a change of DOSE, the dose it changes to differs from
 * the dose it changes from (stated "from … to …", else the drug's dose last recorded before it). Any
 * other is a `medication` fact at the stated dose, its unsupported change wording removed. A
 * `medication` fact whose statement claims an unsupported change loses the wording the same way.
 * Nothing is invented: the drug, dose and timing are the statement's own words.
 */

type Dose = { value: string; unit?: string };

/** Wording on a transcript line that changes a drug (its dose, or whether it is taken). */
const CHANGE_WORDING =
  /\b(?:increas|decreas|reduc|rais|lower|chang|switch|titrat|adjust|doubl|halv|replac|stop|discontinu|withh[eo]ld|ceas|start|restart|commenc|initiat|prescrib|resum)\w*|\b(?:hold|held|begin|began|begun|bump(?:ed|ing)?|add(?:ed|ing)?|cut(?:ting)?)\b|\bgo(?:ing)? (?:up|down)\b|\bput (?:you|him|her|them) on\b|\bfrom\b[^.?!]*\bto\b/i;

/** A change named only to be denied: "no change", "not changing", "don't increase", "unchanged". */
const NEGATED_CHANGE =
  /\b(?:no|not|never|without)\s+(?:\w+\s+)?(?:increas|decreas|reduc|chang|switch|adjust)\w*|\b\w+n['’]t\s+(?:\w+\s+)?(?:increas|decreas|reduc|chang|switch|adjust)\w*|\bunchanged\b|\bsame dose\b/gi;

/** A statement that claims the DOSE changed (a start or a stop is not a change of dose). */
const DOSE_CHANGE_CLAIM = /\b(?:increas|decreas|reduc|rais|lower|chang|switch|titrat|adjust|doubl|halv|uptitrat|downtitrat)\w*/i;

const CHANGE_VERB = '(?:increas|decreas|reduc|rais|lower|chang|switch|titrat|adjust|doubl|halv|uptitrat|downtitrat)\\w*(?:\\s+(?:up|down))?';
/** "Atorvastatin [was] [dose] increased [from 20 mg] to 10 mg" → "Atorvastatin 10 mg". */
const SUBJECT_FIRST = new RegExp(
  `\\s+(?:(?:was|is|has been|have been|been|being|will be)\\s+)?(?:(?:the\\s+)?dose\\s+)?${CHANGE_VERB}(?:\\s+from\\s+.*?)?\\s+to\\s+`,
  'i',
);
/** "Increase [the] [dose of] atorvastatin [from 20 mg] to 10 mg" → "Atorvastatin 10 mg". */
const VERB_FIRST = new RegExp(`^\\s*${CHANGE_VERB}\\s+(?:the\\s+)?(?:dose\\s+of\\s+)?(.+?)(?:\\s+from\\s+.*?)?\\s+to\\s+`, 'i');

const FROM_TO = /\bfrom\b(.*?)\bto\b(.*)$/i;

/**
 * The fact as code reads it. `context` is the text of the lines the fact cites and the two lines before
 * each; `priorDoses` is the drug's dose last recorded before the fact (empty when none is).
 */
export function reconcileDoseClaim(
  fact: { kind: FactKind; statement: string },
  context: string,
  priorDoses: ReadonlyArray<Dose>,
): { kind: FactKind; statement: string } {
  const same = { kind: fact.kind, statement: fact.statement };
  if (fact.kind !== 'dose_change' && fact.kind !== 'medication') return same;
  const claimsChange = DOSE_CHANGE_CLAIM.test(fact.statement);
  if (fact.kind === 'medication' && !claimsChange) return same;

  const worded = CHANGE_WORDING.test(context.replace(NEGATED_CHANGE, ' '));
  const unchanged = claimsChange && sameDose(fact.statement, priorDoses);
  if (worded && !unchanged) return same;
  return { kind: 'medication', statement: withoutChangeWording(fact.statement) };
}

/** The dose a statement leaves the drug on: the "to" side of "from … to …", else every dose it states. */
export function currentDoses(statement: string): Dose[] {
  const fromTo = FROM_TO.exec(statement);
  return numbersFromStatement('medication', fromTo ? fromTo[2]! : statement);
}

/** The statement changes the dose to the dose it changes from (stated, else the prior one). */
function sameDose(statement: string, priorDoses: ReadonlyArray<Dose>): boolean {
  const to = currentDoses(statement);
  if (to.length === 0) return false;
  const fromTo = FROM_TO.exec(statement);
  const stated = fromTo ? numbersFromStatement('medication', fromTo[1]!) : [];
  const before = stated.length > 0 ? stated : priorDoses;
  return before.length > 0 && doseSet(before) === doseSet(to);
}

function doseSet(doses: ReadonlyArray<Dose>): string {
  return [...new Set(doses.map((dose) => `${dose.value}|${dose.unit ?? ''}`))].sort().join(',');
}

function withoutChangeWording(statement: string): string {
  const verbFirst = VERB_FIRST.exec(statement);
  const out = verbFirst ? `${verbFirst[1]} ${statement.slice(verbFirst[0].length)}` : statement.replace(SUBJECT_FIRST, ' ');
  const trimmed = out.replace(/\s+/g, ' ').trim();
  return trimmed ? `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}` : statement;
}

// ------------------------------------------------------------------------------------------------

type DrugFact = Pick<LedgerFact, 'key' | 'kind' | 'statement' | 'aliases'>;

/**
 * {@link reconcileDoseClaim} over one encounter's facts, in transcript order. A fact's prior dose is its
 * drug's dose in the latest earlier medication / dose-change fact of this encounter (as reconciled),
 * else of the earlier encounters' ledgers (latest first, superseded facts skipped). Pure.
 */
export function reconcileDoseChanges<F extends DrugFact & Pick<LedgerFact, 'critical' | 'citations'>>(
  facts: ReadonlyArray<F>,
  earlierLedgers: ReadonlyArray<FactLedgerV1>,
  contextOf: (fact: F) => string,
): F[] {
  const earlier = [...earlierLedgers]
    .sort((a, b) => b.encounterSeq - a.encounterSeq)
    .flatMap((ledger) => [...ledger.facts].reverse().filter((fact) => !fact.supersededBy));
  const out: F[] = [];
  for (const fact of facts) {
    if (fact.kind !== 'dose_change' && fact.kind !== 'medication') {
      out.push(fact);
      continue;
    }
    const drug = medicationName(fact);
    const prior = drug ? priorDose(drug, [...[...out].reverse(), ...earlier]) : [];
    const reconciled = reconcileDoseClaim(fact, contextOf(fact), prior);
    out.push(reconciled.kind === fact.kind && reconciled.statement === fact.statement ? fact : { ...fact, ...reconciled });
  }
  return out;
}

/** The drug's dose in the first of `candidates` (newest first) that states a dose of it. */
function priorDose(drug: string, candidates: ReadonlyArray<DrugFact>): Dose[] {
  for (const candidate of candidates) {
    if (candidate.kind !== 'medication' && candidate.kind !== 'dose_change') continue;
    const parts = drugStatements(candidate.statement) ?? [{ name: medicationName(candidate), statement: candidate.statement }];
    const aliases = new Set(candidate.aliases.map((alias) => alias.toLowerCase()));
    for (const part of parts) {
      if (part.name !== drug && !(parts.length === 1 && aliases.has(drug))) continue;
      const doses = currentDoses(part.statement);
      if (doses.length > 0) return doses;
    }
  }
  return [];
}
