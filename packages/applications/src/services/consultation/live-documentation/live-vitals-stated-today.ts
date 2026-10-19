import { readingsStatedIn } from '../note-composition/stated-vitals';

/**
 * TASK-1074 item 2 — the live prompt's "Vitals stated in this encounter" block, compiled by code: the
 * readings this encounter's transcript states (or that none was); then, apart, those only the same
 * day's earlier visit states, named as that visit's (TASK-1075 item 1 — listing them as "today's"
 * under "the only vitals of this visit" made encounter 2 write encounter 1's BP as its own); and,
 * when the client sent its `Recent Vitals`, that that dated set is the clinic's earlier record.
 *
 * The finalizer's prompt has carried "Vitals stated in this consultation: …" since TASK-1066; the live
 * prompt carried only the clinic line, and every e2e r3 live draft wrote it — or a mix of it and the
 * earlier encounter's BP — as today's General Exam.
 *
 * `null` when there is nothing to say: no clinic set and no stated reading.
 */
export function liveVitalsStatedToday(input: { transcript: string; sameDayPrequel?: string; clinicVitals?: string }): string | null {
  const clinic = input.clinicVitals?.trim() ?? '';
  // TASK-1079 r13 lane V (d) — an undated (or today's) set sent at open is THIS visit's measurement.
  const measured = measuredVitalsOfThisVisit(clinic);
  const stated = readingsStatedIn([{ label: 'this encounter', text: input.transcript }]);
  // TASK-1075 item 1 — the earlier visit's readings are that visit's: listed apart, and only for the
  // vitals this encounter has not restated (e2e r4 L2 enc 2 wrote encounter 1's BP as "this visit's").
  const restated = new Set(stated.map((reading) => reading.vital));
  const earlier = input.sameDayPrequel?.trim()
    ? readingsStatedIn([{ label: 'earlier visit today', text: input.sameDayPrequel }]).filter((reading) => !restated.has(reading.vital))
    : [];
  if (!clinic && stated.length === 0 && earlier.length === 0) return null;
  const lines: string[] = [];
  if (stated.length > 0) lines.push(`Stated in this encounter: ${stated.map((reading) => reading.text).join(', ')}.`);
  else if (!measured) lines.push('No vital has been stated in this encounter yet.');
  if (earlier.length > 0) {
    const readings = earlier.map((reading) => reading.text).join(', ');
    lines.push(
      `Stated at the earlier visit today, not in this encounter: ${readings} — that visit's reading, never this encounter's examination; where it is relevant, write it as "Earlier visit today: ${readings}".`,
    );
  }
  if (measured) {
    lines.push(
      `Measured at this visit (Recent Vitals): ${measured} — today's examination readings, never an earlier record; write them under the examination.`,
    );
  } else if (clinic) {
    const date = /recorded (\d{4}-\d{2}-\d{2})/.exec(clinic)?.[1];
    const dated = date ? ` (${date})` : '';
    lines.push(
      `Recent Vitals${date ? ` (recorded ${date})` : ''} are the clinic's earlier record, not today's examination: an examination section never writes them as today's reading; where the clinician refers to one, write it as "Earlier record${dated}: …".`,
    );
  }
  return lines.join('\n');
}

/** A reading's stated date (`recorded 2025-06-20`, `recorded 2026-09-11T08:40:00Z`). */
const VITALS_RECORDED_DATE = /\brecorded (\d{4}-\d{2}-\d{2})/g;

/**
 * True when every reading in the client's vitals states a date before yesterday (UTC — one day of
 * slack for the clinic's own time zone): those readings are not this consultation's. No stated
 * date, or any recent one, is not history.
 */
export function vitalsAreHistory(vitals: string, now: Date = new Date()): boolean {
  const dates = [...vitals.matchAll(VITALS_RECORDED_DATE)].map((match) => match[1]!);
  if (dates.length === 0) return false;
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return dates.every((date) => date < yesterday);
}

/**
 * TASK-1079 r13 lane V (d) — the client's vitals line as THIS visit's measured readings
 * (`BP 142/90 mmHg, HR 78 bpm`), or `null` when the set is history (`vitalsAreHistory`) or states no
 * reading. ALaaS sends the triage set at open with no date: it is today's examination, not a record.
 */
export function measuredVitalsOfThisVisit(clinicVitals: string | undefined, now: Date = new Date()): string | null {
  const clinic = clinicVitals?.trim() ?? '';
  if (!clinic || vitalsAreHistory(clinic, now)) return null;
  const readings = readingsStatedIn([{ label: 'measured at this visit', text: clinic }]);
  return readings.length > 0 ? readings.map((reading) => reading.text).join(', ') : null;
}
