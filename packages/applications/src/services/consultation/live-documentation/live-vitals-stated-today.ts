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
  const stated = readingsStatedIn([{ label: 'this encounter', text: input.transcript }]);
  // TASK-1075 item 1 — the earlier visit's readings are that visit's: listed apart, and only for the
  // vitals this encounter has not restated (e2e r4 L2 enc 2 wrote encounter 1's BP as "this visit's").
  const restated = new Set(stated.map((reading) => reading.vital));
  const earlier = input.sameDayPrequel?.trim()
    ? readingsStatedIn([{ label: 'earlier visit today', text: input.sameDayPrequel }]).filter((reading) => !restated.has(reading.vital))
    : [];
  if (!clinic && stated.length === 0 && earlier.length === 0) return null;
  const lines = [
    stated.length > 0
      ? `Stated in this encounter: ${stated.map((reading) => reading.text).join(', ')}.`
      : 'No vital has been stated in this encounter yet.',
  ];
  if (earlier.length > 0) {
    const readings = earlier.map((reading) => reading.text).join(', ');
    lines.push(
      `Stated at the earlier visit today, not in this encounter: ${readings} — that visit's reading, never this encounter's examination; where it is relevant, write it as "Earlier visit today: ${readings}".`,
    );
  }
  if (clinic) {
    const date = /recorded (\d{4}-\d{2}-\d{2})/.exec(clinic)?.[1];
    const dated = date ? ` (${date})` : '';
    lines.push(
      `Recent Vitals${date ? ` (recorded ${date})` : ''} are the clinic's earlier record, not today's examination: an examination section never writes them as today's reading; where the clinician refers to one, write it as "Earlier record${dated}: …".`,
    );
  }
  return lines.join('\n');
}
