import { latestReadings, readingsStatedIn } from '../note-composition/stated-vitals';

/**
 * TASK-1074 item 2 — the live prompt's "Vitals stated today" block, compiled by code: the readings
 * this encounter's transcript states, then those the same day's earlier visit states (each vital from
 * the most recent of the two, as the finalizer's Today block reads them), or that none was; and, when
 * the client sent its `Recent Vitals`, that that dated set is the clinic's earlier record.
 *
 * The finalizer's prompt has carried "Vitals stated in this consultation: …" since TASK-1066; the live
 * prompt carried only the clinic line, and every e2e r3 live draft wrote it — or a mix of it and the
 * earlier encounter's BP — as today's General Exam.
 *
 * `null` when there is nothing to say: no clinic set and no stated reading.
 */
export function liveVitalsStatedToday(input: { transcript: string; sameDayPrequel?: string; clinicVitals?: string }): string | null {
  const clinic = input.clinicVitals?.trim() ?? '';
  const readings = latestReadings([
    { seq: 2, readings: readingsStatedIn([{ label: 'this encounter', text: input.transcript }]) },
    { seq: 1, readings: input.sameDayPrequel?.trim() ? readingsStatedIn([{ label: 'earlier visit today', text: input.sameDayPrequel }]) : [] },
  ]);
  if (!clinic && readings.length === 0) return null;
  const lines = [
    readings.length > 0
      ? `Stated in this consultation today: ${readings.map((reading) => `${reading.text} (${reading.label})`).join(', ')}.`
      : 'No vital has been stated today yet.',
  ];
  if (clinic) {
    const date = /recorded (\d{4}-\d{2}-\d{2})/.exec(clinic)?.[1];
    const dated = date ? ` (${date})` : '';
    lines.push(
      `Recent Vitals${date ? ` (recorded ${date})` : ''} are the clinic's earlier record, not today's examination: an examination section never writes them as today's reading; where the clinician refers to one, write it as "Clinic record${dated}: …".`,
    );
  }
  return lines.join('\n');
}
