import type { LedgerFact } from '../fact-ledger/fact-ledger.schema';
import { canonicalDoseText, numbersFromStatement } from '../fact-ledger/fact-ledger-normalise';

/**
 * Which medication or allergen a fact-ledger fact is about, and — across a visit's ledgers — which
 * statement of each is CURRENT. Shared by the note prompt's Today block and the note's code-built
 * "Today's Recorded Facts" block, so both restate one line per drug and per allergen.
 *
 * The extractor keys the same drug several ways (`medication:take_metformin`,
 * `medication:continue_metformin`, `medication:metformin`), so the key is never compared as is: the
 * name is the first word of the key that is neither an instruction verb, a filler nor a dose and
 * that the statement also says, else the first such word of the statement. A brand joins its
 * generic only through the ledger's own `aliases`; there is no drug lexicon here.
 *
 * "Latest" is (encounter, the transcript line the fact was FIRST stated on): a fact citing a line
 * and its ingest duplicate further down is not made newer by the duplicate. At the same line a dose
 * change wins over a plain medication statement.
 */

type NamedFact = Pick<LedgerFact, 'key' | 'statement' | 'aliases'>;

/** One fact with where it was stated: `position` is the order of the first transcript line it cites. */
export interface SubstanceFactEntry {
  fact: Pick<LedgerFact, 'kind' | 'key' | 'statement' | 'aliases'>;
  encounterSeq: number;
  position: number;
}

/**
 * One drug (or allergen): `current` is the latest statement followed by older restatements of the
 * same text; `earlier` the other statements, newest first, each likewise with its restatements.
 */
export interface SubstanceGroup<E> {
  current: E[];
  earlier: E[][];
}

const FILLER = new Set([
  'a',
  'an',
  'the',
  'to',
  'from',
  'of',
  'and',
  'or',
  'with',
  'at',
  'in',
  'on',
  'for',
  'by',
  'per',
  'as',
  'then',
  'now',
  'also',
  'all',
  'i',
  'am',
  'we',
  'will',
  'you',
  'your',
  'he',
  'she',
  'his',
  'her',
  'is',
  'are',
  'was',
  'be',
  'patient',
  'pt',
  'has',
  'have',
  'had',
  'continue',
  'continued',
  'continues',
  'continuing',
  'start',
  'started',
  'starts',
  'starting',
  'begin',
  'began',
  'begun',
  'increase',
  'increased',
  'increases',
  'increasing',
  'decrease',
  'decreased',
  'decreasing',
  'reduce',
  'reduced',
  'reducing',
  'raise',
  'raised',
  'lower',
  'lowered',
  'up',
  'down',
  'titrate',
  'titrated',
  'adjust',
  'adjusted',
  'take',
  'takes',
  'taking',
  'took',
  'taken',
  'stop',
  'stopped',
  'stopping',
  'discontinue',
  'discontinued',
  'hold',
  'held',
  'omit',
  'resume',
  'resumed',
  'restart',
  'restarted',
  'switch',
  'switched',
  'change',
  'changed',
  'add',
  'added',
  'adding',
  'prescribe',
  'prescribed',
  'give',
  'given',
  'use',
  'using',
  'new',
  'same',
  'current',
  'currently',
  'regular',
  'regularly',
  'usual',
  'medication',
  'medications',
  'medicine',
  'medicines',
  'drug',
  'drugs',
  'dose',
  'doses',
  'dosage',
  't',
  'tab',
  'tabs',
  'tablet',
  'tablets',
  'cap',
  'caps',
  'capsule',
  'capsules',
  'inj',
  'injection',
  'syp',
  'syrup',
  'oral',
  'po',
  'mg',
  'mcg',
  'g',
  'ml',
  'iu',
  'units',
  'unit',
  'milligram',
  'milligrams',
  'microgram',
  'micrograms',
  'gram',
  'grams',
  'once',
  'twice',
  'thrice',
  'daily',
  'day',
  'days',
  'od',
  'bd',
  'bid',
  'tid',
  'qid',
  'hs',
  'nightly',
  'night',
  'morning',
  'evening',
]);

const ALLERGY_FILLER = new Set([
  'allergy',
  'allergies',
  'allergic',
  'allergen',
  'reaction',
  'reactions',
  'intolerance',
  'sensitivity',
  'history',
  'known',
  'no',
  'none',
  'nkda',
  'nka',
  'nil',
  'any',
  'denies',
  'drug',
  'drugs',
  'food',
  'medicine',
  'medicines',
]);

const ALLERGIC_TO = /\ballerg(?:ic|y|ies)\s+(?:to\s+)?([a-z][a-z-]{2,})/;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function nameWords(text: string, filler: ReadonlySet<string>): string[] {
  return words(text).filter((word) => word.length >= 3 && /^[a-z]/.test(word) && !/\d/.test(word) && !FILLER.has(word) && !filler.has(word));
}

function keyTerm(key: string): string {
  return key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
}

function nameOf(fact: NamedFact, filler: ReadonlySet<string>, fromStatement: (statement: string) => string | null): string | null {
  const statementWords = new Set(words(fact.statement));
  const keyWords = nameWords(keyTerm(fact.key).replace(/[_-]+/g, ' '), filler);
  return keyWords.find((word) => statementWords.has(word)) ?? fromStatement(fact.statement) ?? keyWords[0] ?? null;
}

/** The drug a medication / dose-change fact is about, lower-cased; `null` when it names none. */
export function medicationName(fact: NamedFact): string | null {
  return nameOf(fact, new Set(), (statement) => nameWords(statement, new Set())[0] ?? null);
}

/** The allergen an allergy fact (or an allergy negation) is about; `null` for "no known allergies". */
export function allergenName(fact: NamedFact): string | null {
  return nameOf(fact, ALLERGY_FILLER, (statement) => {
    const named = ALLERGIC_TO.exec(statement.toLowerCase())?.[1];
    if (named && !ALLERGY_FILLER.has(named) && !FILLER.has(named)) return named;
    return nameWords(statement, ALLERGY_FILLER)[0] ?? null;
  });
}

/** A ledger "vital" is a measurement only when it carries a number ("ECG is normal" is not one). */
export function isMeasuredVital(fact: Pick<LedgerFact, 'numbers' | 'statement'>): boolean {
  return fact.numbers.length > 0 || /\d/.test(fact.statement);
}

/**
 * Statement text compared for "the same statement": case, punctuation and spacing ignored, and a dose
 * read one way (TASK-1079 r14 — "ten milligrams" and "10mg" are the same dose, never a change).
 */
export function statementKey(statement: string): string {
  return words(canonicalDoseText(statement)).join(' ');
}

export function groupMedications<E extends SubstanceFactEntry>(entries: readonly E[]): Array<SubstanceGroup<E>> {
  return groupBySubstance(entries, medicationName);
}

/** A dose: a number with a dose unit ("500mg", "5 milligrams"). */
const DOSE = /\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|units?|milligrams?|micrograms?|grams?)(?![a-z])/i;
/** Where one drug's statement may end and the next one's begin: "and", ";", ", ", ". ". */
const CLAUSE_BREAK = /\s*[.;,]?\s+and\s+|\s*;\s*|,\s+|\.\s+/i;

/**
 * The drugs one medication / dose-change statement names, each with its own part of the statement:
 * "Amlodipine increased to 10mg once daily and Metformin continued at 500mg twice daily" → the
 * amlodipine part and the metformin part. A part with no dose of its own stays with the part
 * before it ("Metformin 500mg in the morning and 1000mg at night" is one drug). `null` unless the
 * statement names two or more different drugs, each with a dose.
 */
export function drugStatements(statement: string): Array<{ name: string; statement: string }> | null {
  const parts: string[] = [];
  for (const part of statement.split(CLAUSE_BREAK)) {
    const text = part.trim().replace(/[.,;\s]+$/, '');
    if (!text) continue;
    if (parts.length > 0 && !DOSE.test(text)) parts[parts.length - 1] += ` and ${text}`;
    else parts.push(text);
  }
  if (parts.length < 2 || !parts.every((part) => DOSE.test(part))) return null;
  const named = parts.map((part) => ({ name: medicationName({ key: '', statement: part, aliases: [] }), part }));
  const names = named.map((entry) => entry.name);
  if (names.some((name) => !name) || new Set(names).size !== names.length) return null;
  return named.map(({ name, part }) => ({ name: name!, statement: `${part.charAt(0).toUpperCase()}${part.slice(1)}.` }));
}

/**
 * One entry per drug: an entry whose statement names several drugs ({@link drugStatements}) becomes
 * one entry per drug, each with that drug's part of the statement, keyed by the drug, with the
 * fact's id and citations. The ledger's aliases stay with the drug the fact's own key names.
 */
function perDrugEntries<E extends SubstanceFactEntry>(entries: readonly E[]): E[] {
  return entries.flatMap((entry) => {
    const drugs = drugStatements(entry.fact.statement);
    if (!drugs) return [entry];
    const own = medicationName(entry.fact);
    const prefix = entry.fact.key.includes(':') ? entry.fact.key.slice(0, entry.fact.key.indexOf(':')) : 'medication';
    return drugs.map(
      ({ name, statement }) =>
        ({
          ...entry,
          fact: { ...entry.fact, key: `${prefix}:${name}`, statement, aliases: name === own ? entry.fact.aliases : [] },
        }) as E,
    );
  });
}

/** A statement that stops or holds a drug: never a note, whatever dose it lacks. */
const STOPS = /\b(?:stop(?:ped|ping|s)?|discontinu\w*|hold|held|withh[eo]ld\w*|omit\w*|cease[ds]?|ceasing)\b/i;

/**
 * A medication / dose-change statement that carries no dose and does not stop or hold the drug — a
 * remark about it (an adherence remark), which {@link groupMedicationLines} keeps as a note rather than
 * a statement of its own. TASK-1079 r14: a dose spelled in words ("ten milligrams") is a dose too.
 */
export function isUndosedStatement(statement: string): boolean {
  return !/\d/.test(statement) && numbersFromStatement('medication', statement).length === 0 && !STOPS.test(statement);
}

/**
 * One drug's line: its {@link SubstanceGroup}, plus `notes` — statements about the drug that carry
 * no dose (an adherence remark such as "forgets the evening dose"), newest first, each with its
 * restatements. A note is never the drug's current statement and never a line of its own.
 */
export interface MedicationLine<E> extends SubstanceGroup<E> {
  notes: E[][];
}

/**
 * {@link groupMedications}, with each drug listed once — a statement naming several drugs counted
 * once per drug, by its own part ({@link drugStatements}). Within a drug that has a dosed statement, a
 * medication or dose-change statement with no dose is a note on its line rather than its current (or
 * earlier) statement; one that stops or holds the drug never is. A group of only such statements that
 * names exactly one drug with a dosed line (its own key named something else — "Patient sometimes
 * forgets the evening Metformin dose", which the extractor may type `dose_change`) joins that line as
 * a note too; one naming no such drug, or several, stays a line of its own.
 */
export function groupMedicationLines<E extends SubstanceFactEntry>(entries: readonly E[]): Array<MedicationLine<E>> {
  entries = perDrugEntries(entries);
  const isNote = (statements: readonly E[]) => isUndosedStatement(statements[0]!.fact.statement);
  const lines: Array<MedicationLine<E>> = groupMedications(entries).map((group) => {
    const statements = [group.current, ...group.earlier];
    const dosed = statements.filter((restatements) => !isNote(restatements));
    if (dosed.length === 0) return { ...group, notes: [] };
    return { current: dosed[0]!, earlier: dosed.slice(1), notes: statements.filter(isNote) };
  });

  const names = lines.map((line) => {
    const all = [line.current, ...line.earlier, ...line.notes].flat();
    return new Set(
      all
        .flatMap((entry) => [medicationName(entry.fact), ...entry.fact.aliases.flatMap((alias) => words(alias))])
        .filter((name): name is string => !!name),
    );
  });
  const merged = new Set<number>();
  lines.forEach((line, index) => {
    const statements = [line.current, ...line.earlier];
    if (line.notes.length > 0 || !statements.every(isNote)) return;
    const said = new Set(statements.flat().flatMap((entry) => words(entry.fact.statement)));
    const named = lines
      .map((_, other) => other)
      .filter(
        (other) => other !== index && !merged.has(other) && !isNote(lines[other]!.current) && [...names[other]!].some((name) => said.has(name)),
      );
    if (named.length !== 1) return;
    lines[named[0]!]!.notes.push(...statements);
    merged.add(index);
  });
  const newestFirst = (a: readonly E[], b: readonly E[]) => b[0]!.encounterSeq - a[0]!.encounterSeq || b[0]!.position - a[0]!.position;
  return lines.filter((_, index) => !merged.has(index)).map((line) => ({ ...line, notes: [...line.notes].sort(newestFirst) }));
}

export function groupAllergies<E extends SubstanceFactEntry>(entries: readonly E[]): Array<SubstanceGroup<E>> {
  return groupBySubstance(entries, allergenName);
}

/**
 * Entries grouped per substance (named by `nameOf`, joined through the ledger's aliases), in the
 * order each substance was first stated; an entry naming no substance is a group of its own.
 */
function groupBySubstance<E extends SubstanceFactEntry>(entries: readonly E[], nameOf: (fact: NamedFact) => string | null): Array<SubstanceGroup<E>> {
  // Union-find over entries that share a name (an alias counts).
  const parent = entries.map((_, index) => index);
  const root = (index: number): number => (parent[index] === index ? index : (parent[index] = root(parent[index]!)));
  const owner = new Map<string, number>();
  entries.forEach((entry, index) => {
    const primary = nameOf(entry.fact);
    if (!primary) return;
    const names = [primary, ...entry.fact.aliases.map((alias) => nameOf({ key: alias, statement: alias, aliases: [] }))];
    for (const name of names) {
      if (!name) continue;
      const other = owner.get(name);
      if (other === undefined) owner.set(name, index);
      else parent[root(index)] = root(other);
    }
  });

  const rank = (index: number) => {
    const entry = entries[index]!;
    return [entry.encounterSeq, entry.position, entry.fact.kind === 'dose_change' ? 1 : 0, index] as const;
  };
  const compare = (a: number, b: number) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
    return 0;
  };

  const members = new Map<number, number[]>();
  entries.forEach((_, index) => {
    const key = root(index);
    members.set(key, [...(members.get(key) ?? []), index]);
  });

  return [...members.values()]
    .map((indexes) => [...indexes].sort(compare))
    .sort((a, b) => compare(a[0]!, b[0]!))
    .map((chronological) => {
      // Newest first, restatements of the same text folded onto their newest occurrence.
      const byText = new Map<string, E[]>();
      for (const index of [...chronological].reverse()) {
        const key = statementKey(entries[index]!.fact.statement);
        byText.set(key, [...(byText.get(key) ?? []), entries[index]!]);
      }
      const [current, ...earlier] = [...byText.values()];
      return { current: current!, earlier };
    });
}
