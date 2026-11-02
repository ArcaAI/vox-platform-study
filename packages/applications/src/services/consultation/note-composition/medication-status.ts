import type { NoteClinicalGuards } from '../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { previousVisitRecords, sameDayPrequelRecords } from './prompt-hygiene';

/**
 * The drugs an earlier dated record stopped: the one register the note path reads. Pure; no model call.
 *
 * Earlier notes are free text with no structured drug status, so the register reads their wording. A
 * "drug" is a word the records themselves bind to a dose or to a dosage form ("Tab Glimepiride",
 * "diclofenac 50 mg", "oral iron"); there is no drug lexicon, so "stopped smoking" or "the earlier label
 * is withdrawn" name nothing. The words that stop a drug and the words that are no drug are configuration
 * (`consultation.note.clinicalGuards`); with none, the register is empty. What surrounds them is grammar.
 *
 * Reading: records oldest first, sentence by sentence (what a record says of its own past is not a current
 * statement when it dates a start: "In 2024 … flunarizine started").
 *  - A stop statement puts the drug on the register, under the date it states, else its record's date.
 *    A later mention of the same stop ("since glimepiride was stopped") keeps the first date.
 *  - Inside the record that stops it, a plain mention is no restart: a note lists a drug and then stops
 *    it. Only an explicit restart after the stop ("held 5 days then restarted") clears it there.
 *  - A later record that states the drug as current clears it.
 *  - Today's transcript clears it only by a clinician's act: restart, resume, start, continue, prescribe.
 *    A question, a refusal ("I am not restarting") or a patient still taking it is no restart.
 *  - A stop with a condition ("Stop allopurinol if rash develops") is none, and a stop with an end or around
 *    a procedure ("Hold metformin for 48 hours", "Stop aspirin 5 days before colonoscopy") is a pause.
 *  - A planned stop ("for 2 more weeks then stop") is no entry until its time has passed, then
 *    `stop_planned`: the record planned it, nothing says it happened. A date that cannot be worked out
 *    is `stop_planned` with `stoppedOn: null`.
 *  - The register keys on drug plus route when the record states one: oral iron stopped says nothing
 *    about IV iron.
 */

export type MedicationRoute = 'oral' | 'parenteral' | 'topical' | 'inhaled';
export type StoppedMedicationStatus = 'stopped' | 'stop_planned';

export interface StoppedMedication {
  /** Lower case, as the records name it: `glimepiride`, `ferrous ascorbate`. */
  drug: string;
  /** The route the stopping record states; `null` when it states none (every route is stopped). */
  route: MedicationRoute | null;
  /** The day it stopped (a planned stop: the day it was due to); `null` for a planned stop with no workable date. */
  stoppedOn: string | null;
  /** The date of the record that says so. */
  sourceDate: string;
  /** `stopped` — a record states it. `stop_planned` — a record planned it and its time has passed, or cannot be worked out. */
  status: StoppedMedicationStatus;
}

export interface DatedRecord {
  /** `YYYY-MM-DD`. */
  date: string;
  text: string;
}

/** `consultation.note.clinicalGuards`' `medication` words. */
export type MedicationStatusVocabulary = NoteClinicalGuards['medication'];

export interface MedicationStatusInput {
  records: readonly DatedRecord[];
  /** Today's transcript lines, oldest first. */
  todayLines: readonly string[];
  consultationDay: string | null;
  /** The configured words. Absent: nothing can be read as a stop, so the register is empty and the note keeps its text. */
  vocabulary: MedicationStatusVocabulary | null | undefined;
}

/**
 * The note source's dated earlier records: the clinic's previous visits under their heading dates, and
 * an earlier visit today under the consultation day. A record with no workable date cannot be placed
 * before or after a stop, and a pre-summary or carried summary is a model's text, not a record.
 */
export function datedRecordsOf(background: ReadonlyArray<{ key: string; text: string }>, consultationDay: string | null): DatedRecord[] {
  const records: DatedRecord[] = [];
  for (const entry of background) {
    if (entry.key === 'previous_visits') {
      for (const record of previousVisitRecords(entry.text.trim())) {
        const date = dayOf(record.split(' · ')[0] ?? '');
        if (date) records.push({ date, text: record });
      }
    } else if (entry.key === 'same_day_prequel' && consultationDay) {
      for (const record of sameDayPrequelRecords(entry.text.trim())) records.push({ date: consultationDay, text: record });
    }
  }
  return records;
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** `YYYY-MM-DD` of an ISO, `24-Feb-2026` or `24/02/2026` date, or of what `Date.parse` reads; else `null`. */
function dayOf(text: string): string | null {
  const value = text.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const named = /^(\d{1,2})[-\s]([a-z]{3})[a-z]*[-\s](\d{4})$/i.exec(value);
  if (named && MONTHS[named[2]!.toLowerCase()]) {
    return `${named[3]}-${String(MONTHS[named[2]!.toLowerCase()]).padStart(2, '0')}-${named[1]!.padStart(2, '0')}`;
  }
  const slashed = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (slashed) return `${slashed[3]}-${slashed[2]!.padStart(2, '0')}-${slashed[1]!.padStart(2, '0')}`;
  // A date with a time zone-free year-month-day reading only: a free-text "last monsoon" is not a date.
  if (!/\d{4}/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// The words -------------------------------------------------------------------------------------

const FORM_WORD = 'tabs?|tablets?|caps?|capsules?|inj|injections?|syp|syrups?|oral|iv|intravenous|infusion|topical';
const DOSE_UNIT = '(?:mg|mcg|microgram|micrograms|g|iu|units?|ml)';
const FORM_LED = new RegExp(`\\b(?:${FORM_WORD})\\.?\\s+([a-z][a-z-]{3,})`, 'gi');
const DOSE_LED = new RegExp(
  `(?:\\b([a-z][a-z-]{3,})\\s+)?\\b([a-z][a-z-]{3,})(?:\\s+(?:mr|sr|xr|er|cr))?\\s+\\d[\\d,.]*\\s*${DOSE_UNIT}\\b(?!\\s*/)(?!/)`,
  'gi',
);

/**
 * Every drug word the records bind to a dose or a form; a two-word name beside its head word. With no
 * configured words none is read, so nothing is taken for a drug.
 */
export function drugVocabulary(records: readonly DatedRecord[], words: MedicationStatusVocabulary | null | undefined): Set<string> {
  const vocabulary = new Set<string>();
  if (!words) return vocabulary;
  const notADrug = new Set(words.notADrugWords.map((word) => word.toLowerCase()));
  const usable = (word: string | undefined): word is string => !!word && !notADrug.has(word) && !/(?:ed|ing)$/.test(word);
  for (const { text } of records) {
    for (const m of text.matchAll(FORM_LED)) if (usable(m[1]?.toLowerCase())) vocabulary.add(m[1]!.toLowerCase());
    for (const m of text.matchAll(DOSE_LED)) {
      const head = m[2]?.toLowerCase();
      if (!usable(head)) continue;
      vocabulary.add(head);
      const before = m[1]?.toLowerCase();
      if (usable(before)) vocabulary.add(`${before} ${head}`);
    }
  }
  return vocabulary;
}

interface Mention {
  drug: string;
  at: number;
  end: number;
}

/** The drugs a sentence names, longest name first at each place, in order; a hyphenated word ("amlodipine-induced") names none. */
function mentionsIn(sentence: string, names: readonly string[]): Mention[] {
  const lower = sentence.toLowerCase();
  const mentions: Mention[] = [];
  for (const drug of names) {
    let from = 0;
    while (from < lower.length) {
      const at = lower.indexOf(drug, from);
      if (at < 0) break;
      from = at + drug.length;
      const before = at > 0 ? lower[at - 1]! : ' ';
      const after = lower[at + drug.length] ?? ' ';
      if (/[a-z0-9-]/.test(before) || /[a-z0-9-]/.test(after)) continue;
      if (mentions.some((other) => at < other.end && other.at < at + drug.length)) continue;
      mentions.push({ drug, at, end: at + drug.length });
    }
  }
  return mentions.sort((a, b) => a.at - b.at);
}

const ROUTE_WORDS: ReadonlyArray<[RegExp, MedicationRoute]> = [
  [/^(?:oral|orally|po|tabs?|tablets?|caps?|capsules?|syp|syrups?)\b/i, 'oral'],
  [/^(?:iv|i\.v\.|intravenous|intravenously|inj|injections?|infusions?|im|sc|subcutaneous)\b/i, 'parenteral'],
  [/^(?:topical|gel|ointment|cream|lotion|shampoo)\b/i, 'topical'],
  [/^(?:inhaled|inhaler|nasal|spray|nebuli[sz]ed)\b/i, 'inhaled'],
];

function routeOfWord(word: string): MedicationRoute | null {
  return ROUTE_WORDS.find(([pattern]) => pattern.test(word))?.[1] ?? null;
}

/** The route a mention states: the form before it, or a form within its dose after it. */
function routeOf(sentence: string, mention: Mention): MedicationRoute | null {
  const before = /([a-z.]+)\.?\s+$/i.exec(sentence.slice(Math.max(0, mention.at - 16), mention.at));
  const route = before ? routeOfWord(before[1]!) : null;
  if (route) return route;
  const after = /^(?:\s+\d[\d,.]*\s*[a-z]*)?\s+([a-z.]+)/i.exec(sentence.slice(mention.end, mention.end + 32));
  return after ? routeOfWord(after[1]!) : null;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

// Stop statements --------------------------------------------------------------------------------

function stopWordPattern(vocabulary: MedicationStatusVocabulary): RegExp {
  const alternatives = vocabulary.stopWords.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return new RegExp(`\\b(?:${alternatives})\\b`, 'gi');
}
/** What stands right before a stop word and takes the stop back: negated, conditional, or only talked about. */
const NOT_A_STOP_BEFORE =
  /(?:\b(?:not|never|without|if|unless|whether|about|before|after|upon|when|may|might|could|can|should|would|consider|considering|considered|thinking of|wants? to|wanted to|plan to|plans to|planning to|to be reviewed for)|n't)\s+(?:to\s+)?(?:be\s+)?(?:\w+\s+)?$/i;
const NOT_A_STOP_AFTER = /^\s*(?:if|when|unless|once|only if|in case|should)\b/i;
/** A condition leading the stop's own clause: "If rash develops, stop allopurinol". */
const CONDITION_LEADS = /\b(?:if|unless|in case|should)\b[^.;]*,\s*$/i;
/** The same after the drug: "Stop allopurinol 100 mg immediately if rash develops", never "Stop aspirin, start X if …". */
const CONDITION_AFTER_OBJECT =
  /^(?:\s+\d[\d,.]*\s*[a-z]*)?(?:\s+(?!and\b|then\b|start\b|add\b)\w+){0,2}?\s*,?\s*(?:if|when|unless|once|only if|in case|should)\b/i;
/** A hold with an end is a pause, not a stop. So is an imperative stop with one. */
const HOLD_WORD = /^(?:hold|holds|held|holding)$/i;
const PAUSABLE_WORD = /^(?:stop|stopping|hold|holds|held|holding)$/i;
const HOLD_ENDS =
  /^\s*(?:for\s+)?(?:\w+\s+)?(?:\d+|one|two|three|four|five|six|seven|ten)\s*(?:more\s+)?(?:days?|weeks?|doses?)\b|^\s*(?:until|till)\b/i;
/** Hours, or a time around a procedure, are a pause whatever the word: "Stop aspirin 5 days before colonoscopy". */
const PAUSE_AFTER =
  /^\s*(?:for\s+)?(?:\w+\s+)?(?:\d+|one|two|three|four|five|six|seven|ten|twelve)\s*(?:more\s+)?(?:hours?|hrs?)\b|^(?:\s+\d[\d,.]*\s*[a-z]*)?\s*(?:before|prior to|ahead of|during|around|while)\b/i;
/** Who acted, standing between a drug and a stop word: the stop is not that drug's subject. */
const OTHER_SUBJECT = /\b(?:he|she|they|patient|pt|wife|husband|son|daughter)\b/i;
/** A stop word followed by its own non-drug object ("stopped smoking"): it names no earlier drug. */
const OWN_OBJECT =
  /^\s+(?!in\b|on\b|by\b|for\b|because\b|due\b|after\b|at\b|since\b|and\b|as\b|at\b|today\b|now\b|from\b|with\b|then\b|or\b|but\b|the\b|her\b|his\b|all\b|taking\b|\d)[a-z]/i;
const FILLER_BEFORE_OBJECT =
  /^(?:\s+(?:the|her|his|all|taking|tab|tabs|tablet|tablets|cap|caps|capsule|capsules|inj|injection|syp|syrup|oral|iv|intravenous|topical)\.?)*\s+/i;
const STATED_DATE = /^[\s(,:-]*(?:on\s+|since\s+)?(\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][a-z]{3,9}[-\s]\d{4}|\d{1,2}\/\d{1,2}\/\d{4})/i;

const OFF_ENDS = /^\s*(?:since|after|for|from|in|because|due|$|[.;,)])/i;
/** How far before a past-tense stop word its subject may sit: its dose and frequency, "Clopidogrel 75 mg oral once daily STOPPED". */
const NEAR_SUBJECT_CHARS = 32;

/** A restart straight after a stop, in the same sentence. */
const RESTART_AFTER = /\b(?:re-?start(?:ed|ing|s)?|resum(?:ed|ing|es?)|re-?introduc(?:ed|ing|es?))\b/i;

interface PlannedStop {
  days: number | null;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};
const UNIT_DAYS: Readonly<Record<string, number>> = { day: 1, week: 7, month: 30 };
const PLAN_PERIOD =
  /\bfor\s+(?:a\s+further\s+|another\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:more\s+|further\s+)?(day|week|month)s?\b[^.;]*$/i;
const STOP_AFTER_PERIOD = /^\s*after\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:more\s+|further\s+)?(day|week|month)s?\b/i;

function periodDays(amount: string, unit: string): number | null {
  const count = /^\d+$/.test(amount) ? Number(amount) : NUMBER_WORDS[amount.toLowerCase()];
  const scale = UNIT_DAYS[unit.toLowerCase()];
  return count && scale ? count * scale : null;
}

/** A stop that is planned, not done: "… for 2 more weeks then stop", "then stop", "to stop after 2 weeks". */
function plannedStop(before: string, word: string, after: string): PlannedStop | null {
  if (!/^(?:stop|discontinue|cease|withdraw)$/i.test(word)) return null;
  const then = /\b(?:then|and)\s+(?:to\s+)?$/i.test(before);
  const period = STOP_AFTER_PERIOD.exec(after);
  if (period) return { days: periodDays(period[1]!, period[2]!) };
  if (!then) return null;
  const stated = PLAN_PERIOD.exec(before);
  return { days: stated ? periodDays(stated[1]!, stated[2]!) : null };
}

interface SentenceEvent {
  kind: 'stop' | 'planned' | 'restart' | 'current';
  mention: Mention;
  route: MedicationRoute | null;
  at: number;
  /** `stop`: a date the sentence states. */
  date?: string | null;
  /** `planned`: days from the record's date. */
  days?: number | null;
}

/** The drugs a stop word acts on: its object when it is a command or has one, else its subject. */
function stoppedBy(sentence: string, word: RegExpExecArray, mentions: readonly Mention[]): Mention[] {
  const end = word.index + word[0].length;
  const after = sentence.slice(end);
  const imperative = /^(?:stop|stopping|discontinue|discontinuing|cease|ceasing|withdraw|withdrawing|hold|holding)$/i.test(word[0]);
  const objects = (): Mention[] => {
    const lead = FILLER_BEFORE_OBJECT.exec(after);
    if (!lead) return [];
    const found: Mention[] = [];
    let cursor = end + lead[0].length;
    for (;;) {
      const mention = mentions.find((item) => item.at === cursor);
      if (!mention) return found;
      found.push(mention);
      const next = /^(?:\s+\d[\d,.]*\s*[a-z]*)?\s*(?:,|\band\b|&|\+)\s*(?:(?:tab|tabs|tablet|cap|capsule|inj|oral)\.?\s+)?/i.exec(
        sentence.slice(mention.end),
      );
      if (!next) return found;
      cursor = mention.end + next[0].length;
    }
  };
  const subjects = (): Mention[] => {
    const earlier = mentions.filter((item) => item.end <= word.index);
    const nearest = earlier[earlier.length - 1];
    if (!nearest || OTHER_SUBJECT.test(sentence.slice(nearest.end, word.index))) return [];
    const found = [nearest];
    for (let index = earlier.length - 2; index >= 0; index--) {
      const between = sentence.slice(earlier[index]!.end, found[0]!.at);
      if (!/^(?:\s+\d[\d,.]*\s*[a-z]*)?\s*(?:\band\b|&|\+)\s*$/i.test(between)) break;
      found.unshift(earlier[index]!);
    }
    return found;
  };
  // "Metformin off since March", "Spironolactone remains off after hyperkalaemia".
  if (word[0].toLowerCase() === 'off') return OFF_ENDS.test(after) ? subjects() : [];
  if (imperative) {
    const named = objects();
    return named.length > 0 ? named : OWN_OBJECT.test(after) ? [] : subjects();
  }
  // "Ramipril stopped …": a drug just before the verb is its subject. "Dr. Menon stopped metformin": its object.
  const earlier = mentions.filter((item) => item.end <= word.index);
  const nearest = earlier[earlier.length - 1];
  if (nearest && word.index - nearest.end <= NEAR_SUBJECT_CHARS && !OTHER_SUBJECT.test(sentence.slice(nearest.end, word.index))) return subjects();
  const named = objects();
  if (named.length > 0) return named;
  return OWN_OBJECT.test(after) ? [] : subjects();
}

/** A word standing before a mention that says it is not current, or only talked about. */
const NOT_CURRENT =
  /\b(?:not|no|never|without|avoid|avoiding|avoided|off|stopped|stopping|discontinued|withdrawn|held|contraindicated|intoleran\w*|allerg\w*|instead of|rather than|history of|h\/o|previously|formerly|earlier|prior|past|had been|was on|were on|took|taken|used to|failed|tried|if|whether|can|could|should|might|may|consider\w*|reconsider\w*|thought|asked|asks|ask|wants?|would|when|since|after|because)\b|n't\b/i;
const CURRENT_VERB =
  /\b(?:re-?start(?:ed|ing|s)?|resum(?:e|ed|ing|es)|re-?introduc(?:e|ed|ing|es)|continu(?:e|ed|es|ing)|go(?:ing)? back (?:to|on)|start(?:ed|ing|s)?|began|begin|add(?:ed|ing|s)?|prescrib(?:e|ed|ing)|on|taking|takes|take|still on|give|given|giving)\b/gi;
/** Today's clinician acting now: a past "started" in a transcript is someone retelling an earlier visit. */
const TODAY_VERB =
  /\b(?:re-?start(?:ed|ing|s)?|resum(?:e|ed|ing|es)|re-?introduc(?:e|ed|ing|es)|continu(?:e|es|ing)|go(?:ing)? back (?:to|on)|start(?:ing|s)?|add(?:ing|s)?|prescrib(?:e|ing)|giving)\b/gi;
/** A start a later note dates, retelling the past ("In 2024 … flunarizine started"): no current statement. */
const DATED_START = /\b(?:19|20)\d{2}\b/;
const RESTART_VERB = /^re-?(?:start|introduc)|^resum/i;
const CURRENT_AFTER =
  /^(?:\s+\d[\d,.]*\s*[a-z]*)?(?:\s+(?:once|twice|thrice)?\s*(?:daily|od|bd|tds|hs))?\s+(?:continued|restarted|resumed|started|added|ongoing)\b/i;
const CURRENT_LIST_LEAD = /^\W*(?:\d+\.\s*)?(?:current\b|rx\b|medicines?\b|medications?\b|treatment\b)[^:]*:/i;
const DOSED_AFTER = /^\s+\d[\d,.]*\s*(?:mg|mcg|g|iu|units?|ml)\b/i;
/** A dosing grid, "Tab Metformin 1-0-1", states a drug as current as a dose does. */
const GRID_AFTER = /^\s+\d+(?:\/\d+)?(?:\s*-\s*\d+(?:\/\d+)?){2,3}(?![\d-])/;
const FORM_THEN_FREQUENCY = new RegExp(`\\b(?:${FORM_WORD})\\.?\\s+$`, 'i');
const FREQUENCY_AFTER = /^\s+(?:od|bd|tds|tid|qid|hs|daily|once daily|twice daily)\b/i;

/** The part of a sentence a mention sits in: commas, semicolons and parentheses bound it. */
function partOf(sentence: string, mention: Mention): string {
  const start = Math.max(sentence.lastIndexOf(',', mention.at), sentence.lastIndexOf('(', mention.at), sentence.lastIndexOf(';', mention.at));
  return sentence.slice(start + 1, mention.at);
}

/** Does the sentence state this mention as current? `clinicianOnly` asks for today's clinician's act, not any statement. */
function statesCurrent(sentence: string, mention: Mention, clinicianOnly: boolean): boolean {
  if (sentence.includes('?')) return false;
  if (NOT_CURRENT.test(partOf(sentence, mention))) return false;
  const after = sentence.slice(mention.end);
  const part = partOf(sentence, mention);
  if (CURRENT_AFTER.test(after)) return !DATED_START.test(part) || RESTART_AFTER.test(after.slice(0, 40));
  const verbs = clinicianOnly ? TODAY_VERB : CURRENT_VERB;
  const before = sentence.slice(0, mention.at);
  const found = [...before.matchAll(verbs)].pop();
  if (found) {
    if (DATED_START.test(part) && !RESTART_VERB.test(found[0])) return false;
    const lead = before.slice(Math.max(0, found.index - 40), found.index);
    const clause = lead.slice(Math.max(lead.lastIndexOf(','), lead.lastIndexOf(';')) + 1);
    if (!NOT_CURRENT.test(clause)) return true;
    return false;
  }
  if (clinicianOnly) return false;
  if (CURRENT_LIST_LEAD.test(sentence)) return true;
  return DOSED_AFTER.test(after) || GRID_AFTER.test(after) || (FORM_THEN_FREQUENCY.test(before) && FREQUENCY_AFTER.test(after));
}

function eventsIn(sentence: string, names: readonly string[], clinicianOnly: boolean, stopWord: RegExp): SentenceEvent[] {
  const mentions = mentionsIn(sentence, names);
  if (mentions.length === 0) return [];
  const events: SentenceEvent[] = [];
  const stopped = new Set<Mention>();
  for (const word of sentence.matchAll(stopWord)) {
    const before = sentence.slice(0, word.index);
    const after = sentence.slice(word.index + word[0].length);
    const acted = stoppedBy(sentence, word as RegExpExecArray, mentions);
    const wordEnd = word.index + word[0].length;
    const object = acted.filter((mention) => mention.at >= wordEnd).pop();
    const tail = object ? sentence.slice(object.end) : after;
    if (
      NOT_A_STOP_BEFORE.test(before) ||
      CONDITION_LEADS.test(before) ||
      NOT_A_STOP_AFTER.test(after) ||
      (object && CONDITION_AFTER_OBJECT.test(tail))
    ) {
      // A negated or conditional stop leaves the drug it names alone: "Do not stop metformin 500 mg".
      for (const mention of acted) stopped.add(mention);
      continue;
    }
    const restart = RESTART_AFTER.exec(after);
    // "held 5 days then restarted": the restart of THIS drug, never one a later drug's clause states or a refusal.
    const restarted =
      !!restart &&
      !mentions.some((item) => item.at >= wordEnd && item.at < wordEnd + restart.index && !acted.includes(item)) &&
      !NOT_CURRENT.test(after.slice(0, restart.index));
    if ((HOLD_WORD.test(word[0]) && HOLD_ENDS.test(after)) || (PAUSABLE_WORD.test(word[0]) && HOLD_ENDS.test(tail)) || PAUSE_AFTER.test(tail)) {
      for (const mention of acted) {
        stopped.add(mention);
        if (restarted) events.push({ kind: 'restart', mention, route: routeOf(sentence, mention), at: wordEnd + restart.index });
      }
      continue;
    }
    const planned = plannedStop(before, word[0], after);
    for (const mention of acted) {
      stopped.add(mention);
      const route = routeOf(sentence, mention);
      if (planned) {
        events.push({ kind: 'planned', mention, route, at: word.index, days: planned.days });
      } else {
        // "stopped 20-Nov-2025", or after the object: "stopped metformin on 2026-05-12".
        const stated = STATED_DATE.exec(mention.at > word.index ? sentence.slice(mention.end) : after)?.[1];
        events.push({ kind: 'stop', mention, route, at: word.index, date: stated ? dayOf(stated) : null });
      }
      if (restarted) events.push({ kind: 'restart', mention, route, at: wordEnd + restart.index });
    }
  }
  for (const mention of mentions) {
    if (stopped.has(mention) || !statesCurrent(sentence, mention, clinicianOnly)) continue;
    events.push({ kind: 'current', mention, route: routeOf(sentence, mention), at: mention.at });
  }
  return events.sort((a, b) => a.at - b.at);
}

// The register -----------------------------------------------------------------------------------

interface DrugState {
  drug: string;
  route: MedicationRoute | null;
  stoppedOn: string | null;
  sourceDate: string;
  status: StoppedMedicationStatus;
}

const keyOf = (drug: string, route: MedicationRoute | null) => `${drug}|${route ?? ''}`;

/** The stop a current statement clears: the same route, or one of the two states none. */
function clearStates(states: Map<string, DrugState>, drug: string, route: MedicationRoute | null): void {
  for (const [key, state] of states) {
    if (state.drug === drug && (route === null || state.route === null || state.route === route)) states.delete(key);
  }
}

/**
 * The register, one entry per drug and route, by drug name. See the module comment for how it reads.
 * The same drug named with and without a route in one record's stop keeps the route the record states.
 */
export function stoppedMedicationRegister(input: MedicationStatusInput): StoppedMedication[] {
  if (!input.vocabulary) return [];
  const stopWord = stopWordPattern(input.vocabulary);
  const records = input.records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => a.record.date.localeCompare(b.record.date) || a.index - b.index)
    .map(({ record }) => record);
  const names = [...drugVocabulary(records, input.vocabulary)].sort((a, b) => b.length - a.length);
  const states = new Map<string, DrugState>();

  for (const record of records) {
    // Within one record a plain mention is no restart: the note lists a drug and then stops it.
    const stoppedHere = new Set<string>();
    for (const sentence of splitSentences(record.text)) {
      for (const event of eventsIn(sentence, names, false, stopWord)) {
        const { drug } = event.mention;
        if (event.kind === 'stop') {
          const route = event.route;
          const key = keyOf(drug, route);
          const held = states.get(key);
          stoppedHere.add(drug);
          if (held?.status === 'stopped') {
            if (event.date && held.stoppedOn && event.date < held.stoppedOn) held.stoppedOn = event.date;
            continue;
          }
          // A stop with no stated route on a drug already stopped by route is the same stop.
          if (!route && [...states.values()].some((state) => state.drug === drug && state.status === 'stopped')) continue;
          // The same, the other way round: the route-less statement came first.
          const unrouted = route ? states.get(keyOf(drug, null)) : undefined;
          if (unrouted?.status === 'stopped') {
            states.delete(keyOf(drug, null));
            states.set(key, { ...unrouted, route });
            continue;
          }
          states.set(key, { drug, route, stoppedOn: event.date ?? record.date, sourceDate: record.date, status: 'stopped' });
        } else if (event.kind === 'planned') {
          const due = event.days === null || event.days === undefined ? null : addDays(record.date, event.days);
          if (due && input.consultationDay && due >= input.consultationDay) continue;
          const route = event.route ?? plannedRouteOf(record.text, event.mention.drug);
          states.set(keyOf(drug, route), { drug, route, stoppedOn: due, sourceDate: record.date, status: 'stop_planned' });
        } else if (event.kind === 'restart') {
          clearStates(states, drug, event.route);
          stoppedHere.delete(drug);
        } else if (!stoppedHere.has(drug)) {
          clearStates(states, drug, event.route);
        }
      }
    }
  }

  for (const line of input.todayLines) {
    for (const sentence of splitSentences(line)) {
      for (const event of eventsIn(sentence, names, true, stopWord)) {
        if (event.kind === 'current') clearStates(states, event.mention.drug, event.route);
      }
    }
  }

  const stopped = [...states.values()].sort((a, b) => a.drug.localeCompare(b.drug) || (a.route ?? '').localeCompare(b.route ?? ''));
  return stopped.map(({ drug, route, stoppedOn, sourceDate, status }) => ({ drug, route, stoppedOn, sourceDate, status }));
}

/** A planned stop rarely repeats its form: the route the record states for that drug anywhere. */
function plannedRouteOf(text: string, drug: string): MedicationRoute | null {
  for (const sentence of splitSentences(text)) {
    for (const mention of mentionsIn(sentence, [drug])) {
      const route = routeOf(sentence, mention);
      if (route) return route;
    }
  }
  return null;
}
