import {
  stoppedMedicationRegister,
  type DatedRecord,
  type MedicationStatusVocabulary,
  type StoppedMedication,
} from '../note-composition/medication-status';
import { previousVisitRecords } from '../note-composition/prompt-hygiene';
import type { PriorRecord } from './pre-summary-allergy-guard';

/**
 * TASK-1122 AC-14, AC-15 — SAFETY: a pre-summary does not list as current a drug an earlier record stopped.
 *
 * A clinician reads this text, also when it is reading-only. The drug is MARKED with its stop date, not
 * hidden (owner decision OD-4): hiding it would be an omission, and a clinician should see what the record
 * said. The register is TASK-1119's (`stoppedMedicationRegister`), read here off the records this
 * pre-summary was generated from. Every path applies this per LINE (`markStoppedLine`), as `guardLine` does,
 * so the streamed path can release a line the moment it is complete.
 *
 * What no input holds raises a warning line at the end: a raw template variable left in the text, or a date
 * no record states. The text itself is not edited for either.
 *
 * Over-marking costs a reader a few words; under-marking costs them the error this guards. So a mention is
 * marked unless its own list item says it is not current. The word lists are the grammar of a note line.
 */

const MARKED = /\(stopped \d{4}-\d{2}-\d{2}|planned to stop/i;
/** Words in a drug's own list item that say it is not current. */
const NOT_CURRENT_ITEM =
  /\b(?:stop(?:ped|ping|s)?|discontinu\w*|ceased?|withdrawn|withheld|held|off|no longer|not on|not taking|never|avoid\w*|intoleran\w*|allerg\w*|previously|formerly|was on|were on|had been|history of|h\/o|instead of|replaced)\b/i;
/** Words right after a substance's name that make it a lab, a diagnosis or a diet, never the drug. */
const NOT_THE_DRUG_AFTER = /^\s+(?:deficien\w*|stud(?:y|ies)|stores?|status|levels?|profile|overload|resistance|tests?|panel|saturation|indices)\b/i;

const ROUTE_WORDS: ReadonlyArray<readonly [RegExp, StoppedMedication['route']]> = [
  [/\b(?:oral|orally|po|tabs?|tablets?|caps?|capsules?|syp|syrups?)\b/i, 'oral'],
  [/\b(?:iv|i\.v\.|intravenous\w*|inj|injections?|infusions?|im|sc|subcutaneous)\b/i, 'parenteral'],
  [/\b(?:topical|gel|ointment|cream|lotion|shampoo)\b/i, 'topical'],
  [/\b(?:inhaled|inhaler|nasal|spray|nebuli[sz]ed)\b/i, 'inhaled'],
];

function statedRoute(item: string): StoppedMedication['route'] {
  return ROUTE_WORDS.find(([pattern]) => pattern.test(item))?.[1] ?? null;
}

function markOf(entry: StoppedMedication): string {
  if (entry.status === 'stopped') return `(stopped ${entry.stoppedOn ?? entry.sourceDate}, per earlier record)`;
  const when = entry.stoppedOn ? ` by ${entry.stoppedOn}` : '';
  return `(an earlier record of ${entry.sourceDate} planned to stop it${when}: check)`;
}

/** The start of each list item of a line: a comma or a semicolon outside parentheses ends one. */
function itemsOf(line: string): Array<{ start: number; end: number }> {
  const items: Array<{ start: number; end: number }> = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (char === ',' || char === ';')) {
      items.push({ start, end: at });
      start = at + 1;
    }
  }
  items.push({ start, end: line.length });
  return items;
}

function statesAsCurrent(item: string, entry: StoppedMedication): boolean {
  const name = entry.drug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?<![\\w-])${name}(?![\\w-])`, 'i').exec(item);
  if (!match) return false;
  if (NOT_THE_DRUG_AFTER.test(item.slice(match.index + match[0].length))) return false;
  if (MARKED.test(item) || NOT_CURRENT_ITEM.test(item)) return false;
  const route = statedRoute(item);
  return !(entry.route && route && route !== entry.route);
}

/** One LINE of a pre-summary with each stopped drug it lists marked, right after its list item. */
export function markStoppedLine(line: string, register: readonly StoppedMedication[]): string {
  if (register.length === 0 || line.includes('?')) return line;
  const items = itemsOf(line);
  let out = '';
  let at = 0;
  for (const { start, end } of items) {
    const item = line.slice(start, end);
    const marks = register.filter((entry) => statesAsCurrent(item, entry));
    const seen = new Set<string>();
    const unique = marks.filter((entry) => {
      const text = markOf(entry);
      if (seen.has(text)) return false;
      seen.add(text);
      return true;
    });
    if (unique.length === 0) continue;
    const trimmed = item.trimEnd();
    const closing = /[.]$/.test(trimmed) ? 1 : 0;
    const insertAt = start + trimmed.length - closing;
    out += `${line.slice(at, insertAt)} ${unique.map(markOf).join(' ')}`;
    at = insertAt;
  }
  return out + line.slice(at);
}

export function guardPreSummaryStoppedMedications(summary: string, register: readonly StoppedMedication[]): string {
  if (register.length === 0) return summary;
  return summary
    .split('\n')
    .map((line) => markStoppedLine(line, register))
    .join('\n');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** ISO (with or without a time), `24-Feb-2026`, `24 February 2026`, `24/02/2026`. */
const ANY_DATE = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{4}|\d{1,2}\/\d{1,2}\/\d{4})\b/g;
const LEADING_DATE = /^\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{4}|\d{1,2}\/\d{1,2}\/\d{4})/;

function dayOf(text: string): string | null {
  const value = text.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const named = /^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{4})$/.exec(value);
  if (named) {
    const month = MONTHS.indexOf(named[2]!.toLowerCase());
    return month < 0 ? null : `${named[3]}-${String(month + 1).padStart(2, '0')}-${named[1]!.padStart(2, '0')}`;
  }
  const slashed = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  return slashed ? `${slashed[3]}-${slashed[2]!.padStart(2, '0')}-${slashed[1]!.padStart(2, '0')}` : null;
}

/** The register over a pre-summary's records. A record with no workable date cannot be placed, so it goes unread. */
export function stoppedMedicationsFromRecords(
  records: readonly PriorRecord[],
  today: string | null,
  vocabulary: MedicationStatusVocabulary | null | undefined,
): StoppedMedication[] {
  const dated: DatedRecord[] = [];
  const seen = new Set<string>();
  const add = (date: string | null, text: string): void => {
    const key = `${date}\n${text}`;
    if (!date || !text.trim() || seen.has(key)) return;
    seen.add(key);
    dated.push({ date, text });
  };
  for (const record of records) {
    const text = record.text ?? '';
    const own = record.date ? dayOf(record.date) : null;
    if (own) {
      add(own, text);
      continue;
    }
    for (const part of previousVisitRecords(text.trim())) {
      add(dayOf(LEADING_DATE.exec(part)?.[1] ?? ''), part);
    }
  }
  return stoppedMedicationRegister({ records: dated, todayLines: [], consultationDay: today, vocabulary });
}

const RAW_VARIABLE = /\(context_[a-z_]+\)|\{\{\s*[\w.]+\s*\}\}/g;

function daysIn(text: string): Set<string> {
  const days = new Set<string>();
  for (const found of text.match(ANY_DATE) ?? []) {
    const day = dayOf(found);
    if (day) days.add(day);
  }
  return days;
}

/** The warning lines for `text`, to append after it, or `null`. `inputs` is everything it was generated from. */
export function preSummaryWarningsTail(text: string, inputs: readonly string[]): string | null {
  const lines: string[] = [];
  const raw = [...new Set(text.match(RAW_VARIABLE) ?? [])];
  if (raw.length > 0) {
    lines.push(`Warning: this pre-summary shows an unfilled template field ${raw.join(', ')}. Check it against the records.`);
  }
  const held = daysIn(inputs.join('\n'));
  const unheld = [...daysIn(text)].filter((day) => !held.has(day));
  if (unheld.length > 0) {
    lines.push(`Warning: this pre-summary states dates no record holds: ${unheld.join(', ')}. Check them against the records.`);
  }
  return lines.length > 0 ? `\n\n${lines.join('\n')}` : null;
}

/** The stored and blocking paths: every stopped drug marked, then the warning lines. */
export function guardPreSummaryRecords(
  summary: string,
  records: readonly PriorRecord[],
  inputs: readonly string[],
  today: string | null,
  vocabulary: MedicationStatusVocabulary | null | undefined,
): string {
  const marked = guardPreSummaryStoppedMedications(summary, stoppedMedicationsFromRecords(records, today, vocabulary));
  // Read before the marks: a date the guard computed is its own, not one the summary states.
  const tail = preSummaryWarningsTail(summary, inputs);
  return tail === null ? marked : `${marked.trimEnd()}${tail}`;
}

/** Today, for a planned stop's "is it due yet". The one clock read of this guard. */
export function preSummaryToday(): string {
  return new Date().toISOString().slice(0, 10);
}
