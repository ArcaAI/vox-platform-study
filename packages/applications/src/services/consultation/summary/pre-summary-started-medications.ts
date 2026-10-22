/**
 * TASK-1092 W4-B (N11, round 19) — a revisit's pre-summary never leaves out a medicine an EARLIER
 * encounter of the same consultation started.
 *
 * Round 18/19: encounter 1 started Aspirin 75 mg; the encounter-2 pre-summary listed the clinic record's
 * "Medications Prescribed (Latest Note): Metformin, Atorvastatin" and never named the aspirin. Two causes:
 * the async (BullMQ) pre-summary path never carried the consultation's earlier encounters at all, and
 * even where the recap reaches the prompt the model may drop a line. This is the deterministic half:
 * code reads the started medicines from the earlier encounters' recaps (`Medicines`, plus a started,
 * dosed line under `Sent for` / `Still open`) and adds each one the pre-summary never names, under its
 * "Medications Prescribed" heading, marked as from that encounter. Nothing is invented: each line is
 * the recap's own statement.
 */
import { ContextItemType } from '@arcaai/domains';
import { ENCOUNTER_RECAP_SCHEMA } from '../fact-ledger/encounter-recap.renderer';
import type { EarlierEncounterReader } from '../harness/same-day-prequel';
import { medicationName } from '../note-composition/medication-currency';

export interface StartedMedication {
  /** The encounter that started it. */
  seq: number;
  /** The drug, lower-cased (`aspirin`). */
  drug: string;
  /** The recap's own statement, without its trailing full stop. */
  text: string;
}

const START_VERB =
  /\b(?:start(?:ed|ing|s)?|begin(?:s|ning)?|began|commenc\w+|initiat\w+|prescrib\w+|add(?:ed|ing)?|put\s+(?:you|him|her|them)\s+on|new\s+(?:medicine|medication|drug|tablet))\b/i;
const STOP_VERB = /\b(?:stop(?:ped|ping|s)?|discontinu\w*|hold|held|withh[eo]ld\w*|omit\w*|cease[ds]?)\b/i;
const DOSE = /\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|units?)(?![a-z])/i;

/** Recap sections whose lines can state a started medicine; the plan sections only when the line is dosed. */
const MEDICINE_SECTION = 'medicines';
const PLAN_SECTIONS: ReadonlySet<string> = new Set(['sent_for', 'still_open']);

/** The started medicines one encounter's stored recap states, in recap order. `[]` when unreadable. */
export function startedMedicationsInRecap(seq: number, content: string | null | undefined): StartedMedication[] {
  if (!content) return [];
  let parsed: { schema?: unknown; sections?: unknown };
  try {
    parsed = JSON.parse(content);
  } catch {
    return [];
  }
  if (!parsed || parsed.schema !== ENCOUNTER_RECAP_SCHEMA || !Array.isArray(parsed.sections)) return [];
  const out: StartedMedication[] = [];
  for (const section of parsed.sections as Array<{ key?: unknown; lines?: unknown }>) {
    const key = typeof section?.key === 'string' ? section.key : '';
    if (key !== MEDICINE_SECTION && !PLAN_SECTIONS.has(key)) continue;
    for (const line of Array.isArray(section.lines) ? (section.lines as Array<{ text?: unknown }>) : []) {
      const text = typeof line?.text === 'string' ? line.text.trim().replace(/[.\s]+$/, '') : '';
      if (!text || !START_VERB.test(text) || STOP_VERB.test(text) || /\ballerg/i.test(text)) continue;
      if (key !== MEDICINE_SECTION && !DOSE.test(text)) continue;
      const drug = medicationName({ key: '', statement: text, aliases: [] });
      if (drug && !out.some((entry) => entry.drug === drug)) out.push({ seq, drug, text });
    }
  }
  return out;
}

/**
 * The medicines the consultation's own earlier encounters (`1 … currentEncounterSeq - 1`) started,
 * oldest first. `[]` for a first encounter or when no recap is readable. Never throws.
 */
export async function resolveStartedMedications(
  reader: EarlierEncounterReader | null | undefined,
  subject: { id?: string | null; currentEncounterSeq?: number | null } | null | undefined,
): Promise<StartedMedication[]> {
  const current = subject?.currentEncounterSeq;
  if (!reader || !subject?.id || typeof current !== 'number' || current < 2) return [];
  const out: StartedMedication[] = [];
  for (let seq = 1; seq < current; seq += 1) {
    try {
      const recap = await reader.findEncounterArtifact(subject.id, ContextItemType.ENCOUNTER_RECAP, seq);
      for (const entry of startedMedicationsInRecap(seq, recap?.content)) {
        if (!out.some((known) => known.drug === entry.drug)) out.push(entry);
      }
    } catch {
      // swallow-ok: an unreadable recap leaves that encounter's medicines out; the pre-summary stands as written
    }
  }
  return out;
}

const MEDICATIONS_HEADING = /^\s*(?:[-*•]\s+|#{1,6}\s+)?(?:\*\*)?\s*medications?\s+prescribed\b/i;

function names(text: string, drug: string): boolean {
  return new RegExp(`\\b${drug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text);
}

function lineOf(entry: StartedMedication): string {
  return `- ${entry.text} (from Encounter ${entry.seq})`;
}

/**
 * `summary` with every started medicine it never names added: right under its "Medications Prescribed"
 * heading, else as a final "Medications Prescribed (earlier encounters of this visit)" block. Unchanged
 * when it names them all (or `started` is empty).
 */
export function guardPreSummaryStartedMedications(summary: string, started: readonly StartedMedication[]): string {
  const missing = started.filter((entry) => !names(summary, entry.drug));
  if (missing.length === 0) return summary;
  const lines = summary.split('\n');
  const heading = lines.findIndex((line) => MEDICATIONS_HEADING.test(line));
  if (heading === -1) {
    return `${summary.trimEnd()}\n\nMedications Prescribed (earlier encounters of this visit):\n${missing.map(lineOf).join('\n')}`;
  }
  lines.splice(heading + 1, 0, ...missing.map(lineOf));
  return lines.join('\n');
}
