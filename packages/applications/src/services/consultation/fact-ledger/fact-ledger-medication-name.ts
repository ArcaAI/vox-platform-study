import { numbersFromStatement } from './fact-ledger-normalise';
import type { FactKind, LedgerFact } from './fact-ledger.schema';

/**
 * TASK-1079 r15 (lane K, item 1) — a medication fact names a drug the transcript says.
 *
 * e2e r15 encounter 2: Recorded Facts listed under Medications the patient's answer "Yes! After break
 * fast, as you said, no stomach upset." and the ASR garble "at a vastet in 10 milligrams at night"
 * (atorvastatin). Code decides it when the ledger is persisted, from the lines the fact cites — there is
 * no drug lexicon; a drug word is any word that is not a common English or dosing word:
 *
 *  1. a key whose term is an utterance fragment (`medication:at_a_vastet_in` — mostly function words)
 *     names no drug: the fact is not a medication fact;
 *  2. a drug word of the key's term that a cited line says → the fact stands;
 *  3. else a drug word of the statement that a cited line says → the fact stands, unless the key named
 *     a drug the lines never say (the model read a drug INTO the line) and the statement's words before
 *     its dose are that same kind of fragment ("at a vastet in");
 *  4. anything else (no drug word a cited line says) is not a medication fact.
 *
 * "Says" means the cited lines; when a cited line states a dose ("So one thousand milligrams twice a day"),
 * the lines just before it count as well — the drug is often named one line earlier ("We need to increase
 * your metformin."). A line with no dose ("Yes! After breakfast…") is judged on its own words only.
 *
 * A fact that fails is dropped from the ledger: nothing is invented, and an utterance without a drug name
 * is never restated as one.
 */

/** Function words (an ASR fragment of a drug name is made of them: "at a vastet in"). */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  'a an the to from of and or with at in on for by per as into onto off up out over under is are was were be been am it its'.split(' '),
);

/**
 * Words that are never a drug's name: common English, conversation, and dosing / timing vocabulary. A
 * drug or supplement name (aspirin, insulin, iron, calcium, vitamin…) is deliberately absent.
 */
const COMMON_WORDS: ReadonlySet<string> = new Set(
  // conversation, pronouns, determiners
  (
    'yes yeah yep no nope not okay ok fine sure right well please thanks thank sorry hello good great alright ' +
    'you your yours he him his she her hers they them their we us our me my mine this that these those there here ' +
    'what which who whom whose when where why how all any some each every both either neither none nothing something ' +
    'anything everything one ones other others another such same own only just also too very really quite much many ' +
    'more most less least few little lot lots bit even still already again ever never always often sometimes usually ' +
    'doctor doctors sir madam patient patients nurse wife husband son daughter mother father brother sister family ' +
    // frequent verbs
    'said say says saying tell told ask asked asking take takes taking took taken give gives given giving gave get gets ' +
    'got getting make makes made making have has had having do does did doing done go goes going went gone come comes ' +
    'came coming keep keeps kept keeping continue continues continued continuing start starts started starting stop ' +
    'stops stopped stopping use uses used using need needs needed want wants wanted know knows knew think thinks thought ' +
    'feel feels felt feeling see sees saw seen look looks looked try tries tried put puts let lets can could will would ' +
    'shall should may might must remember forgot forget eat eats ate eating drink drinks drank drinking sleep slept ' +
    'walk walking walked work working worked check checked checking advise advised prescribe prescribed prescribing ' +
    'increase increased increasing reduce reduced reducing decrease decreased change changed changing switch switched ' +
    'add added adding note noted confirm confirmed repeat repeated reports reported report states stated ' +
    // adjectives / adverbs
    'new old same fine normal high low better worse best worst bad less more after before since until while then now ' +
    'today tonight tomorrow yesterday later early late soon once twice thrice daily weekly monthly nightly regularly ' +
    'upset fast slow break broke broken careful sweet sweets small large big long short full empty hot cold usual ' +
    // dosing, routes, forms, timing, meals
    'dose doses dosage tablet tablets tab tabs pill pills capsule capsules cap caps drop drops syrup injection injections ' +
    'medicine medicines medication medications drug drugs mg mcg milligram milligrams microgram micrograms gram grams ' +
    'unit units ml millilitre millilitres milliliter milliliters oral orally mouth spoon spoons half quarter ' +
    'morning mornings evening evenings night nights noon afternoon bedtime day days week weeks month months year years ' +
    'hour hours minute minutes time times meal meals food breakfast lunch dinner supper empty stomach water milk tea ' +
    'twice thrice every alternate before after with without bd tds od qid hs prn sos stat ' +
    // body / clinical words that are not drug names
    'blood pressure sugar sugars heart chest pain head leg legs body side effect effects allergy allergic rash ' +
    'test tests result results report reports level levels reading readings problem problems issue issues ' +
    // number words
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen ' +
    'eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand point'
  ).split(/\s+/),
);

/**
 * Lower-case word tokens, in any script: a drug the ml-en ASR wrote in Malayalam letters is a word like
 * any other (TASK-1092 NL — owner, 2026-10-22: "Do NOT filter any words"), never a gap that drops the fact.
 */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);
}

/** A word that could be a drug's name: three letters or more, no digit, not a function or common word. */
function drugWords(text: string): string[] {
  return words(text).filter((word) => word.length >= 3 && !/\d/.test(word) && !FUNCTION_WORDS.has(word) && !COMMON_WORDS.has(word));
}

/** "at a vastet in": two or more function words, outnumbering every other word. */
function isFragment(wordsOf: readonly string[]): boolean {
  const fn = wordsOf.filter((word) => FUNCTION_WORDS.has(word)).length;
  return fn >= 2 && fn > wordsOf.length - fn;
}

function keyTerm(key: string): string {
  return (key.includes(':') ? key.slice(key.indexOf(':') + 1) : '').replace(/[_-]+/g, ' ');
}

/** The statement's words before its first number (its dose), or all of them. */
function leadWords(statement: string): string[] {
  const digit = statement.search(/\d/);
  return words(digit >= 0 ? statement.slice(0, digit) : statement).filter((word) => !/\d/.test(word));
}

const JUDGED: ReadonlySet<FactKind> = new Set<FactKind>(['medication', 'dose_change']);

/**
 * Whether a fact may stand as a medication / dose-change fact, judged against `citedText` — the text of
 * the transcript lines it cites — and `contextText`, the lines just before them, which count only when a
 * cited line states a dose. Other kinds always stand.
 */
export function namedMedicationFact(fact: Pick<LedgerFact, 'key' | 'kind' | 'statement' | 'aliases'>, citedText: string, contextText = ''): boolean {
  if (!JUDGED.has(fact.kind)) return true;
  const statesDose = numbersFromStatement('medication', citedText).length > 0;
  const said = new Set(words(statesDose ? `${contextText}\n${citedText}` : citedText));
  const term = keyTerm(fact.key);
  if (isFragment(words(term))) return false;
  const keyDrugs = drugWords(term);
  if (keyDrugs.some((word) => said.has(word))) return true;
  const statementDrugs = drugWords(fact.statement).filter((word) => said.has(word));
  if (statementDrugs.length === 0) return false;
  const keyNamedUnsaid = keyDrugs.length > 0;
  return !(keyNamedUnsaid && isFragment(leadWords(fact.statement)));
}

/** The facts that may stand ({@link namedMedicationFact}), and how many did not. Pure. */
export function withoutUnnamedMedications<F extends Pick<LedgerFact, 'key' | 'kind' | 'statement' | 'aliases' | 'citations'>>(
  facts: ReadonlyArray<F>,
  citedTextOf: (fact: F) => string,
  contextTextOf: (fact: F) => string = () => '',
): { facts: F[]; dropped: number } {
  const kept = facts.filter((fact) => namedMedicationFact(fact, citedTextOf(fact), contextTextOf(fact)));
  return { facts: kept, dropped: facts.length - kept.length };
}
