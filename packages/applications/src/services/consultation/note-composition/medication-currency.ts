import type { LedgerFact } from '../fact-ledger/fact-ledger.schema';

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

/** Statement text compared for "the same statement": case, punctuation and spacing ignored. */
export function statementKey(statement: string): string {
  return words(statement).join(' ');
}

export function groupMedications<E extends SubstanceFactEntry>(entries: readonly E[]): Array<SubstanceGroup<E>> {
  return groupBySubstance(entries, medicationName);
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
